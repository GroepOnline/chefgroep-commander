import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPrivateBearerFile, verifyPublicMcp } from '../../scripts/ci/verify-public-mcp.mjs';

const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://auth.example';
const META = 'https://commander.example/.well-known/oauth-protected-resource/mcp';
const TOKEN = 'example-read-only-test-token-123456789';
const DEFAULT_TRUSTED_ORIGINS = [
  'https://chatgpt.com',
  'https://claude.ai',
  'https://gemini.google.com',
  'https://aistudio.google.com',
];

function corsResponse({
  origin,
  sameOrigin,
  trustedOrigins = DEFAULT_TRUSTED_ORIGINS,
  untrustedStatus = 403,
  includeVary = true,
  fallbackAcao = null,
  wrongAcao = null,
  allowMethods = 'GET, POST, DELETE, OPTIONS',
  allowHeaders = 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization',
}) {
  const vary = includeVary ? { Vary: 'Origin' } : {};
  const preflightAllow = {
    ...(allowMethods !== null ? { 'Access-Control-Allow-Methods': allowMethods } : {}),
    ...(allowHeaders !== null ? { 'Access-Control-Allow-Headers': allowHeaders } : {}),
  };
  if (origin === null) {
    return new Response(null, {
      status: 204,
      headers: {
        ...vary,
        ...preflightAllow,
        ...(fallbackAcao ? { 'Access-Control-Allow-Origin': fallbackAcao } : {}),
      },
    });
  }
  const allowed = origin === sameOrigin || trustedOrigins.includes(origin);
  if (!allowed) {
    return new Response(
      untrustedStatus === 204 ? null : JSON.stringify({ error: 'forbidden MCP origin or host' }),
      {
        status: untrustedStatus,
        headers: untrustedStatus === 204 ? {} : { 'Content-Type': 'application/json' },
      }
    );
  }
  return new Response(null, {
    status: 204,
    headers: {
      ...vary,
      ...preflightAllow,
      'Access-Control-Allow-Origin': wrongAcao ?? origin,
    },
  });
}

function fakeFetch({
  resource = RESOURCE,
  issuer = ISSUER,
  anonymousStatus = 401,
  badChallenge = false,
  authenticatedStatus = 200,
  missingSession = false,
  trustedOrigins = DEFAULT_TRUSTED_ORIGINS,
  untrustedStatus = 403,
  includeVary = true,
  fallbackAcao = null,
  wrongAcao = null,
  allowMethods = 'GET, POST, DELETE, OPTIONS',
  allowHeaders = 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization',
  anonymousAcao = null,
  anonymousVary = true,
  serverCardStatus = 200,
  serverCardEndpoint = resource,
  serverCardAuthResource = resource,
  serverCardAuthProtocol = 'oauth2.1',
  serverCardAuthType = 'oauth2',
  serverCardAuthRequired = true,
  serverCardAuthIssuer = issuer,
  serverCardAuthProtectedResource = META,
  serverCardAuthServerMeta = `${issuer}/.well-known/oauth-authorization-server`,
  serverCardAuthScopes = ['commander:read', 'commander:execute'],
  serverCardAuthBearerMethods = ['header'],
  serverCardUiExtension = true,
} = {}) {
  const requests = [];
  const respond = (value, status = 200, headers = {}) => Response.json(value, { status, headers });
  async function fetchImpl(request, init = {}) {
    const url = new URL(request);
    const route = url.pathname;
    const headers = new Headers(init.headers);
    const auth = headers.get('Authorization') === `Bearer ${TOKEN}`;
    const method = init.method ?? 'GET';
    requests.push({
      host: url.host,
      route,
      method,
      auth,
      origin: headers.get('Origin'),
      requestMethod: headers.get('Access-Control-Request-Method'),
      requestHeaders: headers.get('Access-Control-Request-Headers'),
    });
    if (url.host === 'commander.example' && route === '/healthz') {
      return respond({
        ok: true,
        auth_required: true,
        service: 'commander-gateway',
        device_id: 'dev_fixture',
        remote_routes: 0,
      });
    }
    if (
      url.host === 'commander.example' &&
      route.startsWith('/.well-known/oauth-protected-resource')
    ) {
      return respond({
        resource,
        authorization_servers: [issuer],
        scopes_supported: ['commander:read', 'commander:execute'],
        bearer_methods_supported: ['header'],
      });
    }
    if (url.host === 'auth.example' && route === '/.well-known/oauth-authorization-server') {
      return respond({
        issuer,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/oauth/token`,
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.host === 'commander.example' && route === '/.well-known/mcp/server-card.json') {
      return respond(
        {
          schemaVersion: '1.0',
          endpoint: serverCardEndpoint,
          transport: 'streamable-http',
          capabilities: {
            tools: { listChanged: false },
            ...(serverCardUiExtension
              ? {
                  resources: { listChanged: false },
                  extensions: {
                    'io.modelcontextprotocol/ui': {
                      mimeTypes: ['text/html;profile=mcp-app'],
                    },
                  },
                }
              : {}),
          },
          authentication: {
            required: serverCardAuthRequired,
            type: serverCardAuthType,
            protocol: serverCardAuthProtocol,
            issuer: serverCardAuthIssuer,
            resource: serverCardAuthResource,
            protectedResourceMetadata: serverCardAuthProtectedResource,
            authorizationServerMetadata: serverCardAuthServerMeta,
            scopesSupported: serverCardAuthScopes,
            bearerMethodsSupported: serverCardAuthBearerMethods,
          },
        },
        serverCardStatus
      );
    }
    if (url.host === 'commander.example' && route === '/mcp' && method === 'OPTIONS') {
      return corsResponse({
        origin: headers.get('Origin'),
        sameOrigin: 'https://commander.example',
        trustedOrigins,
        untrustedStatus,
        includeVary,
        fallbackAcao,
        wrongAcao,
        allowMethods,
        allowHeaders,
      });
    }
    if (url.host === 'commander.example' && route === '/mcp' && !auth) {
      return respond({ error: 'unauthorized' }, anonymousStatus, {
        'WWW-Authenticate': badChallenge
          ? 'Bearer'
          : `Bearer resource_metadata="${META}", error="invalid_token"`,
        ...(anonymousVary ? { Vary: 'Origin' } : {}),
        ...(anonymousAcao ? { 'Access-Control-Allow-Origin': anonymousAcao } : {}),
      });
    }
    if (url.host === 'commander.example' && route === '/mcp' && auth) {
      if (init.body.includes('"initialize"')) {
        return respond(
          { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'commander' } } },
          authenticatedStatus,
          {
            ...(missingSession ? {} : { 'Mcp-Session-Id': 'fixture-session-123' }),
          }
        );
      }
      if (init.body.includes('"tools/list"')) {
        assert.equal(new Headers(init.headers).get('Mcp-Session-Id'), 'fixture-session-123');
        return respond({
          jsonrpc: '2.0',
          id: 2,
          result: { tools: [{ name: 'machine.workspace.inspect' }] },
        });
      }
    }
    throw new Error(`unexpected request ${request}`);
  }
  return { fetchImpl, requests };
}

test('remote gateway advertises correct OAuth metadata, PKCE, CORS and anonymous 401', async () => {
  const server = fakeFetch();
  const result = await verifyPublicMcp({ url: RESOURCE, fetchImpl: server.fetchImpl });
  assert.equal(result.health_probe, 'verified');
  assert.equal(result.oauth_discovery, 'verified');
  assert.equal(result.server_card, 'verified');
  assert.equal(result.anonymous_denial, 'verified');
  assert.equal(result.cors_preflight, 'verified');
  assert.equal(result.authorization_server, ISSUER);
  assert.equal(result.device_id, 'dev_fixture');
  assert.equal(result.remote_routes, 0);
  // 5 GETs (healthz, 2 protected-resource docs, auth-server doc, server-card) + POST/GET /mcp + 7 OPTIONS /mcp
  assert.equal(server.requests.length, 14);
  const preflightRequests = server.requests.filter(
    (entry) => entry.method === 'OPTIONS' && entry.origin !== null
  );
  assert.equal(preflightRequests.length, 6);
  for (const preflight of preflightRequests) {
    assert.equal(preflight.requestMethod, 'POST');
    assert.equal(preflight.requestHeaders, 'authorization, content-type');
  }
});

test('CORS preflight and Vary: Origin regressions fail closed', async () => {
  for (const [options, expected] of [
    [
      { trustedOrigins: ['https://chatgpt.com'] },
      /OPTIONS \/mcp must return 204 for https:\/\/claude\.ai/,
    ],
    [{ untrustedStatus: 204 }, /OPTIONS \/mcp must return 403 for untrusted origin/],
    [{ includeVary: false }, /OPTIONS \/mcp must include Vary: Origin/],
    [{ allowMethods: null }, /OPTIONS \/mcp must allow POST in Access-Control-Allow-Methods/],
    [
      { allowMethods: 'GET, OPTIONS' },
      /OPTIONS \/mcp must allow POST in Access-Control-Allow-Methods/,
    ],
    [
      { allowHeaders: null },
      /OPTIONS \/mcp must allow authorization and content-type in Access-Control-Allow-Headers/,
    ],
    [
      { allowHeaders: 'Content-Type' },
      /OPTIONS \/mcp must allow authorization and content-type in Access-Control-Allow-Headers/,
    ],
    [
      { allowHeaders: 'Authorization' },
      /OPTIONS \/mcp must allow authorization and content-type in Access-Control-Allow-Headers/,
    ],
    [
      { fallbackAcao: 'https://chatgpt.com' },
      /OPTIONS \/mcp without Origin must omit Access-Control-Allow-Origin/,
    ],
    [{ wrongAcao: 'https://chatgpt.com' }, /OPTIONS \/mcp must echo Access-Control-Allow-Origin/],
    [{ anonymousVary: false }, /Vary: Origin missing on anonymous POST \/mcp/],
    [
      { anonymousAcao: 'https://chatgpt.com' },
      /Access-Control-Allow-Origin must be omitted on POST \/mcp/,
    ],
  ]) {
    const server = fakeFetch(options);
    await assert.rejects(verifyPublicMcp({ url: RESOURCE, fetchImpl: server.fetchImpl }), expected);
  }
});

test('authenticated initialize and tools/list use the returned MCP session', async () => {
  const server = fakeFetch();
  const result = await verifyPublicMcp({
    url: RESOURCE,
    fetchImpl: server.fetchImpl,
    bearer: TOKEN,
  });
  assert.equal(result.authenticated_mcp, 'verified');
  assert.equal(result.tool_count, 1);
  assert.equal(server.requests.at(-1).auth, true);
  assert.ok(!JSON.stringify(result).includes(TOKEN), 'bearer must never appear in result');
});

test('remote verifier refuses HTTP, credentials, query, fragment and wrong paths', async () => {
  const server = fakeFetch();
  for (const url of [
    'http://commander.example/mcp',
    'https://user:pass@commander.example/mcp',
    'https://commander.example/mcp?token=secret',
    'https://commander.example/mcp#secret',
    'https://commander.example/',
  ]) {
    await assert.rejects(verifyPublicMcp({ url, fetchImpl: server.fetchImpl }), /HTTPS \/mcp URL/);
  }
  assert.equal(server.requests.length, 0);
});

test('resource mismatch, anonymous bypass and missing challenge all fail closed', async () => {
  for (const options of [
    { resource: 'https://different.example/mcp' },
    { anonymousStatus: 200 },
    { badChallenge: true },
    { issuer: 'http://auth.example' },
  ]) {
    const server = fakeFetch(options);
    await assert.rejects(verifyPublicMcp({ url: RESOURCE, fetchImpl: server.fetchImpl }));
  }
});

test('server card availability, HTTPS endpoint parity, auth resource and UI extension fail closed', async () => {
  for (const [options, expected] of [
    [{ serverCardStatus: 404 }, /MCP server card must be HTTP 200/],
    [{ serverCardEndpoint: 'http://commander.example/mcp' }, /server card endpoint must use HTTPS/],
    [
      { serverCardEndpoint: 'https://evil.example/mcp' },
      /server card endpoint must equal MCP resource URL/,
    ],
    [
      { serverCardAuthResource: 'https://different.example/mcp' },
      /server card authentication\.resource must equal MCP resource URL/,
    ],
    [
      { serverCardAuthRequired: false },
      /server card authentication\.required must be true/,
    ],
    [
      { serverCardAuthType: 'bearer' },
      /server card authentication\.type must be oauth2/,
    ],
    [
      { serverCardAuthProtocol: 'oauth2.0' },
      /server card authentication\.protocol must be oauth2\.1/,
    ],
    [
      { serverCardAuthIssuer: 'https://other-issuer.example' },
      /server card authentication\.issuer must match authorization server/,
    ],
    [
      { serverCardAuthProtectedResource: 'https://commander.example/.well-known/wrong' },
      /server card authentication\.protectedResourceMetadata must equal discovery URL/,
    ],
    [
      { serverCardAuthServerMeta: 'https://auth.example/.well-known/wrong' },
      /server card authentication\.authorizationServerMetadata must equal issuer metadata URL/,
    ],
    [
      { serverCardAuthScopes: ['commander:execute'] },
      /server card authentication\.scopesSupported missing commander:read/,
    ],
    [
      { serverCardAuthScopes: ['commander:read'] },
      /server card authentication\.scopesSupported missing commander:execute/,
    ],
    [
      { serverCardAuthBearerMethods: ['body'] },
      /server card authentication\.bearerMethodsSupported missing header/,
    ],
    [
      { serverCardUiExtension: false },
      /server card io\.modelcontextprotocol\/ui extension missing/,
    ],
  ]) {
    const server = fakeFetch(options);
    await assert.rejects(verifyPublicMcp({ url: RESOURCE, fetchImpl: server.fetchImpl }), expected);
  }
});

test('MCP session must be returned for authenticated listing', async () => {
  const server = fakeFetch({ missingSession: true });
  await assert.rejects(
    verifyPublicMcp({ url: RESOURCE, fetchImpl: server.fetchImpl, bearer: TOKEN }),
    /session header missing/
  );
});

test('MCP auth failure does not masquerade as success', async () => {
  const server = fakeFetch({ authenticatedStatus: 401 });
  await assert.rejects(
    verifyPublicMcp({ url: RESOURCE, fetchImpl: server.fetchImpl, bearer: TOKEN }),
    /authenticated initialize failed/
  );
});

test('private bearer file is bound to a single descriptor and rejects symlink substitution', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-mcp-token-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const token = path.join(folder, 'token');
  fs.writeFileSync(token, TOKEN, { mode: 0o600 });
  assert.equal(readPrivateBearerFile(token), TOKEN);
  fs.chmodSync(token, 0o644);
  assert.throws(() => readPrivateBearerFile(token), /private regular file/);
  fs.chmodSync(token, 0o600);
  const link = path.join(folder, 'link');
  fs.symlinkSync(token, link);
  if (process.platform !== 'win32') {
    assert.throws(() => readPrivateBearerFile(link), { code: 'ELOOP' });
  }
  const directory = path.join(folder, 'folder');
  fs.mkdirSync(directory, { mode: 0o700 });
  assert.throws(() => readPrivateBearerFile(directory), /private regular file|EISDIR/);
  const huge = path.join(folder, 'oversize');
  fs.writeFileSync(huge, TOKEN.repeat(200), { mode: 0o600 });
  assert.throws(() => readPrivateBearerFile(huge), /private regular file/);
});

const STABLE = 'https://commander.chefgroep.online/mcp';
const INTERNAL = 'https://auth.chefgroep.online';

function internalFixture({
  advertisedIssuer = INTERNAL,
  service = 'chefgroep-commander-gateway',
  resourceScopes = ['commander:read'],
  authorityScopes = ['commander:read'],
  tokenEndpoint = INTERNAL + '/oauth/token',
  healthStatus = 200,
  serverCardStatus = 200,
  serverCardAuthOverrides = {},
} = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    calls.push({ host: url.hostname, path: url.pathname, method, origin: headers.get('Origin') });
    assert.ok(!headers.has('Authorization'));
    assert.equal(init.redirect, 'error');
    if (url.origin === new URL(STABLE).origin) {
      if (url.pathname === '/healthz') {
        if (healthStatus === 403) {
          return new Response('Your request was blocked.', {
            status: 403,
            headers: { 'content-type': 'text/plain', server: 'cloudflare' },
          });
        }
        return Response.json({ ok: true, auth_required: true, service }, { status: healthStatus });
      }
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return Response.json({
          resource: STABLE,
          authorization_servers: [advertisedIssuer],
          scopes_supported: resourceScopes,
          bearer_methods_supported: ['header'],
        });
      }
      if (url.pathname === '/.well-known/mcp/server-card.json') {
        return Response.json(
          {
            schemaVersion: '1.0',
            endpoint: STABLE,
            transport: 'streamable-http',
            capabilities: {
              tools: { listChanged: false },
              resources: { listChanged: false },
              extensions: {
                'io.modelcontextprotocol/ui': {
                  mimeTypes: ['text/html;profile=mcp-app'],
                },
              },
            },
            authentication: {
              required: true,
              type: 'oauth2',
              protocol: 'oauth2.1',
              issuer: advertisedIssuer,
              resource: STABLE,
              protectedResourceMetadata:
                'https://commander.chefgroep.online/.well-known/oauth-protected-resource/mcp',
              authorizationServerMetadata: `${advertisedIssuer}/.well-known/oauth-authorization-server`,
              scopesSupported: resourceScopes,
              bearerMethodsSupported: ['header'],
              ...serverCardAuthOverrides,
            },
          },
          { status: serverCardStatus }
        );
      }
      if (url.href === STABLE && method === 'OPTIONS') {
        return corsResponse({
          origin: headers.get('Origin'),
          sameOrigin: new URL(STABLE).origin,
        });
      }
      if (url.href === STABLE && (method === 'POST' || method === 'GET')) {
        return Response.json(
          {},
          {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer resource_metadata="https://commander.chefgroep.online/.well-known/oauth-protected-resource/mcp", error="invalid_token"',
              vary: 'Origin',
            },
          }
        );
      }
    }
    if (url.origin === INTERNAL && url.pathname === '/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer: INTERNAL,
        authorization_endpoint: INTERNAL + '/authorize',
        token_endpoint: tokenEndpoint,
        scopes_supported: authorityScopes,
        code_challenge_methods_supported: ['S256'],
      });
    }
    throw new Error('test fixture refused a non-internal destination');
  };
  return { calls, fetchImpl };
}
const internalRead = (fixture, extra = {}) =>
  verifyPublicMcp({
    url: STABLE,
    profile: 'internal-read-discovery',
    fetchImpl: fixture.fetchImpl,
    ...extra,
  });

test('internal cutover can verify a read-only resource without registration or credentials', async () => {
  const f = internalFixture();
  const result = await internalRead(f);
  assert.equal(result.health_probe, 'verified');
  assert.equal(result.server_card, 'verified');
  assert.equal(result.cors_preflight, 'verified');
  assert.equal(result.authorization_server, INTERNAL);
  assert.equal(result.advertised_scope, 'commander:read');
  assert.equal(result.client_consent, 'not_tested');
  assert.deepEqual(
    f.calls.map((c) => c.method),
    [
      'GET',
      'GET',
      'GET',
      'GET',
      'GET',
      'POST',
      'GET',
      'OPTIONS',
      'OPTIONS',
      'OPTIONS',
      'OPTIONS',
      'OPTIONS',
      'OPTIONS',
      'OPTIONS',
    ]
  );
});

test('internal cutover tolerates edge-restricted HTTP 403 on /healthz without false-failing', async () => {
  const f = internalFixture({ healthStatus: 403 });
  const result = await internalRead(f);
  assert.equal(result.health_probe, 'edge_restricted');
  assert.equal(result.gateway, null);
  assert.equal(result.oauth_discovery, 'verified');
  assert.equal(result.cors_preflight, 'verified');

  const unhealthy = internalFixture({ healthStatus: 503 });
  await assert.rejects(internalRead(unhealthy), /gateway health must be HTTP 200/);
});

test('internal cutover does not consult the dev issuer or accept a dev resource', async () => {
  const f = internalFixture({ advertisedIssuer: 'https://auth-dev.chefgroep.online' });
  await assert.rejects(internalRead(f), /expected internal issuer/);
  assert.ok(f.calls.every((c) => c.host === new URL(STABLE).hostname));
  const other = internalFixture();
  await assert.rejects(
    internalRead(other, { url: 'https://commander-dev.chefgroep.online/mcp' }),
    /exact internal Commander resource/
  );
  await assert.rejects(internalRead(other, { bearer: TOKEN }), /does not accept credentials/);
  assert.equal(other.calls.length, 0);
});

test('internal cutover requires OAuth 2.1 metadata on /.well-known/mcp/server-card.json', async () => {
  for (const [serverCardAuthOverrides, error] of [
    [{ protocol: 'bearer' }, /server card authentication\.protocol must be oauth2\.1/],
    [
      { issuer: 'https://auth-dev.chefgroep.online' },
      /server card authentication\.issuer must match authorization server/,
    ],
    [
      { protectedResourceMetadata: 'https://commander.chefgroep.online/.well-known/wrong' },
      /server card authentication\.protectedResourceMetadata must equal discovery URL/,
    ],
    [
      { authorizationServerMetadata: 'https://auth-dev.chefgroep.online/.well-known/oauth-authorization-server' },
      /server card authentication\.authorizationServerMetadata must equal issuer metadata URL/,
    ],
    [
      { scopesSupported: ['commander:execute'] },
      /server card authentication\.scopesSupported missing commander:read/,
    ],
    [
      { bearerMethodsSupported: [] },
      /server card authentication\.bearerMethodsSupported missing header/,
    ],
  ]) {
    const f = internalFixture({ serverCardAuthOverrides });
    await assert.rejects(internalRead(f), error);
    assert.ok(f.calls.every((c) => c.method === 'GET'));
  }
});

test('internal cutover requires read on both metadata documents and internal OAuth endpoints', async () => {
  for (const [options, error] of [
    [{ service: 'another-service' }, /Commander gateway identity/],
    [{ resourceScopes: ['commander:execute'] }, /read scope missing/],
    [{ authorityScopes: ['commander:execute'] }, /issuer read scope missing/],
    [
      { tokenEndpoint: 'https://auth-dev.chefgroep.online/oauth/token' },
      /internal OAuth endpoints/,
    ],
    [{ serverCardStatus: 404 }, /MCP server card must be HTTP 200/],
    [
      { serverCardAuthOverrides: { protocol: 'oauth2.0' } },
      /server card authentication\.protocol must be oauth2\.1/,
    ],
    [
      { serverCardAuthOverrides: { issuer: 'https://auth-dev.chefgroep.online' } },
      /server card authentication\.issuer must match authorization server/,
    ],
    [
      { serverCardAuthOverrides: { scopesSupported: ['commander:execute'] } },
      /server card authentication\.scopesSupported missing commander:read/,
    ],
  ]) {
    const f = internalFixture(options);
    await assert.rejects(internalRead(f), error);
    assert.ok(f.calls.every((c) => c.method === 'GET'));
  }
});
