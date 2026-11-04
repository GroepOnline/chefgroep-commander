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

export class SitesBridgeConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SitesBridgeConfigError';
  }
}

export function readBridgeConfig(env = process.env) {
  const rawUrl = env.COMMANDER_UPSTREAM_MCP_URL;
  const authorization = env.COMMANDER_UPSTREAM_AUTHORIZATION;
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
      'COMMANDER_UPSTREAM_MCP_URL must be HTTPS, end in /mcp, and contain no credentials, query, or fragment',
    );
  }
  if (
    typeof authorization !== 'string' ||
    !/^Bearer [^\s]{24,8192}$/.test(authorization)
  ) {
    throw new SitesBridgeConfigError(
      'COMMANDER_UPSTREAM_AUTHORIZATION must be a non-empty Bearer secret',
    );
  }
  return Object.freeze({ url: url.href, authorization });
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
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_REQUEST_BYTES) {
      throw new RangeError('request body too large');
    }
  }
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_REQUEST_BYTES) throw new RangeError('request body too large');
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
  let body;
  try {
    body = await boundedBody(request);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return jsonError(413, 'request_too_large');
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
