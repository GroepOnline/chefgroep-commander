import { GraphDenied, createGraphRuntime } from './runtime.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const MAX_BODY_BYTES = 16 * 1024;

async function boundedText(request) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        return text + decoder.decode();
      }
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) return null;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function json(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function loopbackUrl(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (!LOOPBACK_HOSTS.has(url.hostname)) return null;
  return url;
}

export async function graphFetch(request) {
  const url = loopbackUrl(request);
  if (!url) return json(403, { error: 'graph worker is loopback-only' });
  const runtime = createGraphRuntime({ host: 'worker' });
  if (request.method === 'GET' && url.pathname === '/graph') return json(200, runtime.describe());
  if (request.method === 'POST' && url.pathname === '/graph/plan') {
    const length = request.headers.get('content-length');
    if (length !== null && !/^\d+$/.test(length)) {
      return json(400, { error: 'invalid content-length', code: 'GRAPH_INPUT_REJECTED' });
    }
    if (length !== null && Number(length) > MAX_BODY_BYTES) {
      return json(413, { error: 'graph plan body is too large', code: 'GRAPH_INPUT_REJECTED' });
    }
    let body;
    try {
      const text = await boundedText(request);
      if (text === null) {
        return json(413, { error: 'graph plan body is too large', code: 'GRAPH_INPUT_REJECTED' });
      }
      body = JSON.parse(text);
    } catch {
      return json(400, { error: 'graph plan body must be JSON', code: 'GRAPH_INPUT_REJECTED' });
    }
    try {
      const plan = await runtime.walk(body);
      return json(200, plan);
    } catch (err) {
      if (err instanceof GraphDenied) return json(400, { error: err.message, code: err.code });
      throw err;
    }
  }
  if (url.pathname === '/graph' || url.pathname === '/graph/plan') {
    const allowed = url.pathname === '/graph' ? 'GET' : 'POST';
    return json(405, { error: 'method not allowed' }, { Allow: allowed });
  }
  return json(404, { error: 'not found' });
}
