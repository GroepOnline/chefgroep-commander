import { timingSafeEqual } from 'node:crypto';

const MAX_REQUEST_BYTES = 1024 * 1024;
const REQUEST_HEADERS = Object.freeze([
  'accept',
  'content-type',
  'mcp-protocol-version',
  'mcp-session-id',
]);
const RESPONSE_HEADERS = Object.freeze([
  'cache-control',
  'content-type',
  'mcp-protocol-version',
  'mcp-session-id',
]);
const ALLOWED_METHODS = new Set(['GET', 'POST', 'DELETE']);
class RequestBodyTooLargeError extends Error {}
class InvalidContentLengthError extends Error {}

export class SitesBridgeConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SitesBridgeConfigError';
  }
}

export function readBridgeConfig(env = process.env) {
  const rawUrl = env.COMMANDER_UPSTREAM_MCP_URL;
  const authorization = env.COMMANDER_UPSTREAM_AUTHORIZATION;
  const bridgeAuthorization = env.COMMANDER_BRIDGE_AUTHORIZATION;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new SitesBridgeConfigError('COMMANDER_UPSTREAM_MCP_URL is required');
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SitesBridgeConfigError('COMMANDER_UPSTREAM_MCP_URL must be a valid URL');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith('/mcp')
  ) {
    throw new SitesBridgeConfigError(
      'COMMANDER_UPSTREAM_MCP_URL must be HTTPS, end in /mcp, and contain no credentials, query, or fragment'
    );
  }
  if (typeof authorization !== 'string' || !/^Bearer [^\s]{24,8192}$/.test(authorization)) {
    throw new SitesBridgeConfigError(
      'COMMANDER_UPSTREAM_AUTHORIZATION must be a non-empty Bearer secret'
    );
  }
  if (
    typeof bridgeAuthorization !== 'string' ||
    !/^Bearer [A-Za-z0-9._~+/-]{32,8192}={0,2}$/.test(bridgeAuthorization) ||
    bridgeAuthorization === authorization
  ) {
    throw new SitesBridgeConfigError(
      'COMMANDER_BRIDGE_AUTHORIZATION must be an independent Bearer secret of at least 32 characters'
    );
  }
  return Object.freeze({ url: url.href, authorization, bridgeAuthorization });
}

function jsonError(status, code) {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
    },
  });
}

async function boundedBody(request) {
  if (request.method === 'GET' || request.method === 'DELETE') return undefined;
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const bytes = Number(declared);
    if (!/^[0-9]+$/.test(declared) || !Number.isSafeInteger(bytes)) {
      await request.body?.cancel().catch(() => {});
      throw new InvalidContentLengthError('invalid content-length');
    }
    if (bytes > MAX_REQUEST_BYTES) {
      await request.body?.cancel().catch(() => {});
      throw new RequestBodyTooLargeError('request body too large');
    }
  }
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_REQUEST_BYTES - size) {
        await reader.cancel().catch(() => {});
        throw new RequestBodyTooLargeError('request body too large');
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function forwardMcpRequest(request, options = {}) {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { allow: 'GET, POST, DELETE, OPTIONS', 'cache-control': 'no-store' },
    });
  }
  if (!ALLOWED_METHODS.has(method)) {
    return new Response(null, {
      status: 405,
      headers: { allow: 'GET, POST, DELETE, OPTIONS', 'cache-control': 'no-store' },
    });
  }

  let config;
  try {
    config = readBridgeConfig(options.env);
  } catch (error) {
    if (!(error instanceof SitesBridgeConfigError)) throw error;
    return jsonError(503, 'bridge_not_configured');
  }
  const encoder = new TextEncoder();
  const supplied = encoder.encode(request.headers.get('authorization') ?? '');
  const expected = encoder.encode(config.bridgeAuthorization);
  if (supplied.byteLength !== expected.byteLength || !timingSafeEqual(supplied, expected)) {
    const response = jsonError(401, 'bridge_unauthorized');
    response.headers.set('www-authenticate', 'Bearer realm="commander-sites"');
    return response;
  }
  let body;
  try {
    body = await boundedBody(request);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) return jsonError(413, 'request_too_large');
    if (error instanceof InvalidContentLengthError) return jsonError(400, 'invalid_content_length');
    throw error;
  }

  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('authorization', config.authorization);

  const fetchImpl = options.fetchImpl ?? fetch;
  let upstream;
  try {
    upstream = await fetchImpl(config.url, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal: request.signal,
    });
  } catch {
    return jsonError(502, 'upstream_unavailable');
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel().catch(() => {});
    return jsonError(502, 'upstream_redirect_rejected');
  }
  if (upstream.status === 401 || upstream.status === 403) {
    await upstream.body?.cancel().catch(() => {});
    return jsonError(502, 'upstream_authorization_failed');
  }

  const responseHeaders = new Headers();
  for (const name of RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  responseHeaders.set('cache-control', 'no-store');
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
