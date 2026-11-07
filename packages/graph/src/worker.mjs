import { GraphDenied, createGraphRuntime } from './runtime.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const MAX_BODY_BYTES = 16 * 1024;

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
    const declared = Number(request.headers.get('content-length') || 0);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return json(413, { error: 'graph plan body is too large', code: 'GRAPH_INPUT_REJECTED' });
    }
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return json(413, { error: 'graph plan body is too large', code: 'GRAPH_INPUT_REJECTED' });
    }
    let body;
    try {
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
    return json(405, { error: 'method not allowed' }, { Allow: 'GET, POST' });
  }
  return json(404, { error: 'not found' });
}
