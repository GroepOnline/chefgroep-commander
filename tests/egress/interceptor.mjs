/**
 * Network interceptor for isolated Commander tests.
 * Fails the process on unexpected destinations. Does not attach to the live DC service.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  const primary = first && typeof first === 'object' ? first : {};
  const overrides = second && typeof second === 'object' ? second : {};
  const opts = { ...primary, ...overrides };
  // A Unix socket or caller-supplied connector can reach destinations which
  // are unrelated to the apparent host. Inspect those before host allowlists.
  if (opts.socketPath) return 'unix-socket';
  if (
    typeof opts.createConnection === 'function' ||
    typeof opts.lookup === 'function' ||
    (opts.agent && opts.agent !== mod.globalAgent && opts.agent !== false)
  ) {
    return 'custom-connection';
  }
  // A URL's destination must not be made allowlisted by a separate "host"
  // option. Keep "hostname" as an explicit override, but inspect URLs first.
  // Node's URL + options form allows an explicit `hostname: undefined` to
  // clear the URL hostname, in which case `host` selects the destination.
  if (Object.hasOwn(overrides, 'hostname')) {
    return overrides.hostname || overrides.host || 'localhost';
  }
  if (opts.hostname) return opts.hostname;
  if (typeof first === 'string') {
    try {
      return new URL(first).hostname;
    } catch {
      return opts.host || first;
    }
  }
  if (first instanceof URL) return first.hostname;
  if (opts.host) return opts.host;
  return 'localhost';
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
    const opts = args[0];
    const host =
      typeof opts === 'string' ||
      (opts && typeof opts === 'object' && (opts.path || opts.socketPath))
        ? 'unix-socket'
        : opts && typeof opts === 'object' && typeof opts.lookup === 'function'
          ? 'custom-connection'
          : opts && typeof opts === 'object'
            ? opts.host || opts.hostname || 'localhost'
            : typeof args[1] === 'string'
              ? args[1]
              : 'localhost';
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
  const opts = args[0];
  const host =
    typeof opts === 'object' && opts
      ? opts.path || opts.socketPath
        ? 'unix-socket'
        : opts.host || opts.hostname
      : typeof args[1] === 'string'
        ? args[1]
        : undefined;
  if (host) record('net.Socket.connect', host);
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
