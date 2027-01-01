#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'commander-remote-verifier', version: '1' },
  },
};

function endpoint(raw) {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/mcp'
  ) {
    throw new Error('Remote MCP verification requires an HTTPS /mcp URL without credentials');
  }
  return url;
}

async function getJson(fetchImpl, url, init = {}) {
  const response = await fetchImpl(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    ...init,
  });
  return { response, data: await response.json().catch(() => null) };
}

const INTERNAL_READ = 'internal-read-discovery';
const INTERNAL_RESOURCE = 'https://commander.chefgroep.online/mcp';
const INTERNAL_ISSUER = 'https://auth.chefgroep.online';
export const TRUSTED_CORS_ORIGINS = Object.freeze([
  'https://chatgpt.com',
  'https://claude.ai',
  'https://gemini.google.com',
  'https://aistudio.google.com',
]);
const UNTRUSTED_CORS_ORIGIN = 'https://evil.example';

function hasScope(data, scope) {
  return Array.isArray(data?.scopes_supported) && data.scopes_supported.includes(scope);
}

function hasHeaderToken(headerValue, token) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return false;
  const expected = token.toLowerCase();
  return headerValue
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .includes(expected);
}

function hasVaryOrigin(varyHeader) {
  return hasHeaderToken(varyHeader, 'origin');
}

function expectMetadata(data, resource, authorizationServer, requireExecute) {
  assert.equal(data?.resource, resource, 'OAuth metadata resource must equal MCP URL');
  assert.deepEqual(data.authorization_servers, [authorizationServer]);
  assert.ok(hasScope(data, 'commander:read'), 'read scope missing');
  if (requireExecute) assert.ok(hasScope(data, 'commander:execute'), 'execute scope missing');
  assert.ok(data.bearer_methods_supported.includes('header'), 'bearer header method missing');
}

function expectServerCard({
  response,
  data,
  resourceHref,
  authorizationServer,
  discoveryHref,
  requireExecute,
}) {
  assert.equal(response.status, 200, 'MCP server card must be HTTP 200');
  assert.equal(typeof data?.endpoint, 'string', 'server card endpoint missing');
  const cardEndpoint = new URL(data.endpoint);
  assert.equal(cardEndpoint.protocol, 'https:', 'server card endpoint must use HTTPS');
  assert.equal(data.endpoint, resourceHref, 'server card endpoint must equal MCP resource URL');

  const auth = data?.authentication;
  assert.equal(auth?.required, true, 'server card authentication.required must be true');
  assert.equal(auth?.type, 'oauth2', 'server card authentication.type must be oauth2');
  assert.equal(auth?.protocol, 'oauth2.1', 'server card authentication.protocol must be oauth2.1');
  assert.equal(
    auth?.issuer,
    authorizationServer,
    'server card authentication.issuer must match authorization server'
  );
  assert.equal(
    auth?.resource,
    resourceHref,
    'server card authentication.resource must equal MCP resource URL'
  );
  assert.equal(
    auth?.protectedResourceMetadata,
    discoveryHref,
    'server card authentication.protectedResourceMetadata must match OAuth resource discovery URL'
  );
  assert.equal(
    auth?.authorizationServerMetadata,
    `${authorizationServer}/.well-known/oauth-authorization-server`,
    'server card authentication.authorizationServerMetadata must match authorization server metadata URL'
  );
  assert.ok(
    Array.isArray(auth?.scopesSupported) && auth.scopesSupported.includes('commander:read'),
    'server card authentication.scopesSupported missing commander:read'
  );
  if (requireExecute) {
    assert.ok(
      auth.scopesSupported.includes('commander:execute'),
      'server card authentication.scopesSupported missing commander:execute'
    );
  }
  assert.ok(
    Array.isArray(auth?.bearerMethodsSupported) && auth.bearerMethodsSupported.includes('header'),
    'server card authentication.bearerMethodsSupported must include header'
  );

  const uiExtension = data?.capabilities?.extensions?.['io.modelcontextprotocol/ui'];
  assert.ok(
    Array.isArray(uiExtension?.mimeTypes) &&
      uiExtension.mimeTypes.includes('text/html;profile=mcp-app'),
    'server card io.modelcontextprotocol/ui extension missing'
  );
}

function expectAnonymousChallenge(response, discoveryHref, method) {
  assert.equal(response.status, 401, `anonymous ${method} /mcp must be rejected`);
  const challenge = response.headers.get('www-authenticate') ?? '';
  assert.ok(challenge.startsWith('Bearer '), `WWW-Authenticate Bearer missing on ${method} /mcp`);
  assert.ok(
    challenge.includes(`resource_metadata="${discoveryHref}"`),
    `Bearer challenge on ${method} /mcp must advertise exact protected resource metadata`
  );
  assert.ok(
    hasVaryOrigin(response.headers.get('vary')),
    `Vary: Origin missing on anonymous ${method} /mcp`
  );
  assert.equal(
    response.headers.get('access-control-allow-origin'),
    null,
    `Access-Control-Allow-Origin must be omitted on ${method} /mcp without Origin`
  );
}

async function verifyCorsPreflight(fetchImpl, resource, origin) {
  const preflightHeaders = {
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'authorization, content-type',
  };
  const allowedOrigins = [...new Set([...TRUSTED_CORS_ORIGINS, origin])];
  for (const allowedOrigin of allowedOrigins) {
    const response = await fetchImpl(resource, {
      method: 'OPTIONS',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: { Origin: allowedOrigin, ...preflightHeaders },
    });
    assert.equal(response.status, 204, `OPTIONS /mcp must return 204 for ${allowedOrigin}`);
    assert.equal(
      response.headers.get('access-control-allow-origin'),
      allowedOrigin,
      `OPTIONS /mcp must echo Access-Control-Allow-Origin for ${allowedOrigin}`
    );
    assert.ok(
      hasHeaderToken(response.headers.get('access-control-allow-methods'), 'post'),
      `OPTIONS /mcp must allow POST in Access-Control-Allow-Methods for ${allowedOrigin}`
    );
    assert.ok(
      hasHeaderToken(response.headers.get('access-control-allow-headers'), 'authorization') &&
        hasHeaderToken(response.headers.get('access-control-allow-headers'), 'content-type'),
      `OPTIONS /mcp must allow authorization and content-type in Access-Control-Allow-Headers for ${allowedOrigin}`
    );
    assert.ok(
      hasVaryOrigin(response.headers.get('vary')),
      `OPTIONS /mcp must include Vary: Origin for ${allowedOrigin}`
    );
  }

  const untrusted = await fetchImpl(resource, {
    method: 'OPTIONS',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { Origin: UNTRUSTED_CORS_ORIGIN, ...preflightHeaders },
  });
  assert.equal(
    untrusted.status,
    403,
    `OPTIONS /mcp must return 403 for untrusted origin ${UNTRUSTED_CORS_ORIGIN}`
  );
  assert.equal(
    untrusted.headers.get('access-control-allow-origin'),
    null,
    'OPTIONS /mcp must not emit Access-Control-Allow-Origin for untrusted origin'
  );

  const withoutOrigin = await fetchImpl(resource, {
    method: 'OPTIONS',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(withoutOrigin.status, 204, 'OPTIONS /mcp without Origin must return 204');
  assert.equal(
    withoutOrigin.headers.get('access-control-allow-origin'),
    null,
    'OPTIONS /mcp without Origin must omit Access-Control-Allow-Origin'
  );
  assert.ok(
    hasVaryOrigin(withoutOrigin.headers.get('vary')),
    'OPTIONS /mcp without Origin must include Vary: Origin'
  );
}

export async function verifyPublicMcp({
  url,
  fetchImpl = fetch,
  bearer = null,
  profile = 'default',
  allowEdgeRestrictedHealthz = undefined,
}) {
  assert.ok(['default', INTERNAL_READ].includes(profile), 'unknown verification profile');
  const internalRead = profile === INTERNAL_READ;
  const tolerateEdgeHealthz403 = allowEdgeRestrictedHealthz ?? internalRead;
  if (internalRead) {
    assert.equal(url, INTERNAL_RESOURCE, 'expected exact internal Commander resource');
    assert.equal(bearer, null, 'internal discovery does not accept credentials');
  }
  const resource = endpoint(url);
  const origin = resource.origin;
  const metadataPath = '/.well-known/oauth-protected-resource/mcp';
  const discovery = new URL(metadataPath, origin);
  const { response: healthResponse, data: health } = await getJson(
    fetchImpl,
    new URL('/healthz', origin)
  );
  const healthEdgeRestricted = tolerateEdgeHealthz403 && healthResponse.status === 403;
  if (!healthEdgeRestricted) {
    assert.equal(healthResponse.status, 200, 'gateway health must be HTTP 200');
    assert.equal(health?.ok, true, 'gateway unhealthy');
    assert.equal(health?.auth_required, true, 'public MCP must require authentication');
    if (internalRead)
      assert.equal(
        health.service,
        'chefgroep-commander-gateway',
        'expected Commander gateway identity'
      );
  }

  const { response: metaResponse, data: metadata } = await getJson(fetchImpl, discovery);
  assert.equal(metaResponse.status, 200, 'OAuth resource discovery must be HTTP 200');
  const authorizationServer = metadata?.authorization_servers?.[0];
  assert.equal(typeof authorizationServer, 'string', 'authorization server missing');
  if (internalRead) assert.equal(authorizationServer, INTERNAL_ISSUER, 'expected internal issuer');
  const issuer = new URL(authorizationServer);
  assert.equal(issuer.protocol, 'https:', 'authorization server must use HTTPS');
  expectMetadata(metadata, resource.href, issuer.href.replace(/\/$/, ''), !internalRead);

  const { response: rootMetaResponse, data: rootMeta } = await getJson(
    fetchImpl,
    new URL('/.well-known/oauth-protected-resource', origin)
  );
  assert.equal(rootMetaResponse.status, 200, 'root OAuth discovery must be HTTP 200');
  expectMetadata(rootMeta, resource.href, issuer.href.replace(/\/$/, ''), !internalRead);

  const { response: serverMetaResponse, data: serverMeta } = await getJson(
    fetchImpl,
    new URL('/.well-known/oauth-authorization-server', issuer)
  );
  assert.equal(serverMetaResponse.status, 200, 'authorization server discovery must be HTTP 200');
  assert.equal(serverMeta?.issuer, issuer.href.replace(/\/$/, ''), 'issuer mismatch');
  assert.ok(
    new URL(serverMeta.authorization_endpoint).protocol === 'https:',
    'authorize HTTPS required'
  );
  assert.ok(new URL(serverMeta.token_endpoint).protocol === 'https:', 'token HTTPS required');
  if (internalRead) {
    assert.ok(hasScope(serverMeta, 'commander:read'), 'issuer read scope missing');
    for (const raw of [serverMeta.authorization_endpoint, serverMeta.token_endpoint]) {
      const oauthEndpoint = new URL(raw);
      assert.ok(
        oauthEndpoint.origin === INTERNAL_ISSUER &&
          !oauthEndpoint.username &&
          !oauthEndpoint.password &&
          !oauthEndpoint.hash,
        'expected internal OAuth endpoints'
      );
    }
  }
  assert.ok(serverMeta.code_challenge_methods_supported?.includes('S256'), 'PKCE S256 required');

  const { response: serverCardResponse, data: serverCard } = await getJson(
    fetchImpl,
    new URL('/.well-known/mcp/server-card.json', origin)
  );
  expectServerCard({
    response: serverCardResponse,
    data: serverCard,
    resourceHref: resource.href,
    authorizationServer: issuer.href.replace(/\/$/, ''),
    discoveryHref: discovery.href,
    requireExecute: !internalRead,
  });

  const { response: unauthorizedPost } = await getJson(fetchImpl, resource, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(INIT),
  });
  expectAnonymousChallenge(unauthorizedPost, discovery.href, 'POST');

  const { response: unauthorizedGet } = await getJson(fetchImpl, resource, {
    method: 'GET',
    headers: {
      Accept: 'text/event-stream',
    },
  });
  expectAnonymousChallenge(unauthorizedGet, discovery.href, 'GET');

  await verifyCorsPreflight(fetchImpl, resource, origin);

  const result = {
    url: resource.href,
    health_probe: healthEdgeRestricted ? 'edge_restricted' : 'verified',
    gateway: healthEdgeRestricted ? null : (health.service ?? null),
    device_id: healthEdgeRestricted ? null : (health.device_id ?? null),
    remote_routes: healthEdgeRestricted ? null : (health.remote_routes ?? null),
    authorization_server: issuer.href.replace(/\/$/, ''),
    oauth_discovery: 'verified',
    server_card: 'verified',
    anonymous_denial: 'verified',
    cors_preflight: 'verified',
    ...(internalRead ? { advertised_scope: 'commander:read', client_consent: 'not_tested' } : {}),
    ...(bearer ? { authenticated_mcp: 'not_run' } : {}),
  };
  if (bearer) {
    const authHeaders = {
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    const { response: initResponse, data: init } = await getJson(fetchImpl, resource, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(INIT),
    });
    assert.equal(initResponse.status, 200, 'authenticated initialize failed');
    assert.ok(init?.result?.serverInfo, 'MCP initialize response invalid');
    const session = initResponse.headers.get('mcp-session-id');
    assert.ok(session, 'MCP session header missing');
    const { response: listResponse, data: listing } = await getJson(fetchImpl, resource, {
      method: 'POST',
      headers: { ...authHeaders, 'Mcp-Session-Id': session },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    assert.equal(listResponse.status, 200, 'authenticated tools/list failed');
    assert.ok(
      Array.isArray(listing?.result?.tools) && listing.result.tools.length > 0,
      'tools/list empty'
    );
    result.authenticated_mcp = 'verified';
    result.tool_count = listing.result.tools.length;
  }
  return result;
}

function cliArgs(argv) {
  if (argv[0] === '--internal-read-discovery') {
    if (argv.length !== 1) throw new Error('Internal discovery takes no URL or credentials');
    return { url: INTERNAL_RESOURCE, profile: INTERNAL_READ };
  }
  if (![1, 3].includes(argv.length) || (argv.length === 3 && argv[1] !== '--token-file')) {
    throw new Error(
      'Usage: node scripts/ci/verify-public-mcp.mjs https://HOST/mcp [--token-file /private/path] | --internal-read-discovery'
    );
  }
  return { url: argv[0], tokenFile: argv[2] };
}

export function readPrivateBearerFile(tokenFile) {
  // Opening once with O_NOFOLLOW prevents a TOCTOU symlink swap after path validation.
  // Verify metadata and read from the same open file descriptor, never from the path.
  const fd = fs.openSync(tokenFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stats = fs.fstatSync(fd);
    if (!stats.isFile() || (stats.mode & 0o077) !== 0 || stats.size > 4096) {
      throw new Error(
        'MCP bearer token file must be a private regular file (mode 0600, max 4 KiB)'
      );
    }
    const bearer = fs.readFileSync(fd, 'utf8').trim();
    if (bearer.length < 24 || /\s/.test(bearer))
      throw new Error('MCP bearer token file is invalid');
    return bearer;
  } finally {
    fs.closeSync(fd);
  }
}

async function main(argv) {
  const { url, tokenFile, profile } = cliArgs(argv);
  const bearer = tokenFile ? readPrivateBearerFile(tokenFile) : null;
  const result = await verifyPublicMcp({ url, bearer, profile });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Remote MCP verification failed: ${error.message}`);
    process.exitCode = 1;
  });
}
