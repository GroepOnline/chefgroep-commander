/**
 * Network interceptor for isolated Commander tests.
 * Fails the process on unexpected destinations. Does not attach to the live DC service.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, urlToHttpOptions } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const KNOWN = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/egress/known-runtime-destinations.json'), 'utf8')
);
const HOSTS = KNOWN.vendor?.hosts ?? KNOWN.hosts ?? [];

export const seen = [];

function allowed(host) {
  if (!host) return false;
  const h = String(host).replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  return HOSTS.some((k) => h === k || h.endsWith('.' + k));
}

function record(kind, host, extra) {
  // A genuinely hostless TCP request defaults to localhost. Alternate
  // transports are never treated as localhost merely because host is absent.
  const destination = host || 'unknown';
  const entry = { kind, host: destination, extra, t: Date.now() };
  seen.push(entry);
  if (!allowed(destination) && process.env.COMMANDER_EGRESS_MODE !== 'record') {
    throw new Error(`unexpected egress ${kind} -> ${destination}`);
  }
}

function requestDestination(first, second, mod) {
  const primary =
    typeof first === 'string'
      ? urlToHttpOptions(new URL(first))
      : first instanceof URL
        ? urlToHttpOptions(first)
        : first && typeof first === 'object'
          ? first
          : {};
  const overrides = second && typeof second === 'object' ? second : {};
  // Node copies enumerable options over the URL-derived options. Non-enumerable
  // overrides must not change the destination checked by this interceptor.
  const opts = { ...primary, ...overrides };
  if (opts.socketPath) return 'unix-socket';
  if (
    typeof opts.createConnection === 'function' ||
    typeof opts.lookup === 'function' ||
    (opts.agent && opts.agent !== mod.globalAgent && opts.agent !== false)
  ) {
    return 'custom-connection';
  }
  return opts.hostname || opts.host || 'localhost';
}

function socketOptionDestination(opts) {
  if (opts.path || opts.socketPath) return 'unix-socket';
  if (typeof opts.lookup === 'function') return 'custom-connection';
  return opts.host || opts.hostname || 'localhost';
}

function socketDestination(args) {
  const first = args[0];
  if (Array.isArray(first)) {
    // Node's original connect export passes [options, callback] to Socket.
    // Also check properties on the array itself: a caller-created array without
    // Node's private normalization marker is treated as an options object.
    const outer = socketOptionDestination(first);
    const inner = first[0];
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) {
      return 'custom-connection';
    }
    return !allowed(outer) ? outer : socketOptionDestination(inner);
  }
  if (first && typeof first === 'object') return socketOptionDestination(first);
  // Numeric strings are TCP ports in Node's overload, not pipe paths.
  if (typeof first === 'string' && !(Number(first) >= 0)) return 'unix-socket';
  return typeof args[1] === 'string' ? args[1] : 'localhost';
}

function patch(mod, name) {
  const orig = mod[name];
  mod[name] = function patched(...args) {
    const host = requestDestination(args[0], args[1], mod);
    record(name, host, typeof args[0] === 'string' ? args[0] : undefined);
    return orig.apply(this, args);
  };
}

patch(http, 'request');
patch(http, 'get');
patch(https, 'request');
patch(https, 'get');

for (const method of ['connect', 'createConnection']) {
  const orig = net[method];
  net[method] = function patchedNetConnection(...args) {
    const host = socketDestination(args);
    record('net.' + method, host);
    return orig.apply(this, args);
  };
}

// Named ESM imports (`import { connect } from 'node:net'`) snapshot the
// original exports and bypass the wrappers above. The Socket prototype is the
// single convergence point for every construction path, so patching it keeps
// the gate closed for named and namespace imports too.
const origSocketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function patchedSocketConnect(...args) {
  record('net.Socket.connect', socketDestination(args));
  return origSocketConnect.apply(this, args);
};

if (globalThis.fetch) {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let host;
    try {
      host = new URL(url, 'http://localhost').hostname;
    } catch {
      host = String(url);
    }
    // Undici can use a caller-supplied dispatcher to ignore the apparent URL
    // destination. Keep it in the same fail-closed category as custom sockets.
    record('fetch', init?.dispatcher ? 'custom-connection' : host, url);
    return origFetch(input, init);
  };
}

// Keep named HTTP/HTTPS/net imports bound to the same instrumented exports.
syncBuiltinESMExports();
