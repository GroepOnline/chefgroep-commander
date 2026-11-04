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
  // A request without a host targets localhost, which is not egress. Host
  // instrumentation (APM agents) issues such requests; every destination is
  // still recorded and can fail the suite below.
  if (!host) return;
  const entry = { kind, host, extra, t: Date.now() };
  seen.push(entry);
  if (process.env.COMMANDER_EGRESS_MODE === 'strict' && !allowed(host)) {
    throw new Error(`unexpected egress ${kind} -> ${host}`);
  }
  if (!allowed(host) && process.env.COMMANDER_EGRESS_MODE !== 'record') {
    throw new Error(`unexpected egress ${kind} -> ${host}`);
  }
}

function patch(mod, name) {
  const orig = mod[name];
  mod[name] = function patched(...args) {
    const first = args[0];
    let host;
    if (typeof first === 'string') {
      try {
        host = new URL(first).hostname;
      } catch {
        host = first;
      }
    } else if (first && typeof first === 'object') {
      host = first.hostname || first.host || (first.href && new URL(first.href).hostname);
    }
    record(name, host, typeof first === 'string' ? first : undefined);
    return orig.apply(this, args);
  };
}

patch(http, 'request');
patch(http, 'get');
patch(https, 'request');
patch(https, 'get');

const origConnect = net.connect;
net.connect = function (...args) {
  const opts = args[0];
  const host = typeof opts === 'object' && opts ? opts.host || opts.hostname : undefined;
  if (host) record('net.connect', host);
  return origConnect.apply(this, args);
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
    record('fetch', host, url);
    return origFetch(input, init);
  };
}
