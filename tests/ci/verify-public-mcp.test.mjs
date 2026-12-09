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

function fakeFetch({
  resource = RESOURCE,
  issuer = ISSUER,
  anonymousStatus = 401,
  badChallenge = false,
  authenticatedStatus = 200,
  missingSession = false,
} = {}) {
  const requests = [];
  const respond = (value, status = 200, headers = {}) => Response.json(value, { status, headers });
  async function fetchImpl(request, init = {}) {
    const url = new URL(request);
    const route = url.pathname;
    const auth = new Headers(init.headers).get('Authorization') === `Bearer ${TOKEN}`;
    requests.push({ host: url.host, route, method: init.method ?? 'GET', auth });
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
    if (url.host === 'commander.example' && route === '/mcp' && !auth) {
      return respond({ error: 'unauthorized' }, anonymousStatus, {
        'WWW-Authenticate': badChallenge
          ? 'Bearer'
          : `Bearer resource_metadata="${META}", error="invalid_token"`,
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

test('remote gateway advertises correct OAuth metadata, PKCE and anonymous 401', async () => {
  const server = fakeFetch();
  const result = await verifyPublicMcp({ url: RESOURCE, fetchImpl: server.fetchImpl });
  assert.equal(result.oauth_discovery, 'verified');
  assert.equal(result.anonymous_denial, 'verified');
  assert.equal(result.authorization_server, ISSUER);
  assert.equal(result.device_id, 'dev_fixture');
  assert.equal(result.remote_routes, 0);
  assert.equal(server.requests.length, 5);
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
} = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    calls.push({ host: url.hostname, path: url.pathname, method: init.method ?? 'GET' });
    assert.ok(!new Headers(init.headers).has('Authorization'));
    assert.equal(init.redirect, 'error');
    if (url.origin === new URL(STABLE).origin) {
      if (url.pathname === '/healthz')
        return Response.json({ ok: true, auth_required: true, service });
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return Response.json({
          resource: STABLE,
          authorization_servers: [advertisedIssuer],
          scopes_supported: resourceScopes,
          bearer_methods_supported: ['header'],
        });
      }
      if (url.href === STABLE && init.method === 'POST') {
        return Response.json(
          {},
          {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer resource_metadata="https://commander.chefgroep.online/.well-known/oauth-protected-resource/mcp"',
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
  assert.equal(result.authorization_server, INTERNAL);
  assert.equal(result.advertised_scope, 'commander:read');
  assert.equal(result.client_consent, 'not_tested');
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ['GET', 'GET', 'GET', 'GET', 'POST']
  );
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

test('internal cutover requires read on both metadata documents and internal OAuth endpoints', async () => {
  for (const [options, error] of [
    [{ service: 'another-service' }, /Commander gateway identity/],
    [{ resourceScopes: ['commander:execute'] }, /read scope missing/],
    [{ authorityScopes: ['commander:execute'] }, /issuer read scope missing/],
    [
      { tokenEndpoint: 'https://auth-dev.chefgroep.online/oauth/token' },
      /internal OAuth endpoints/,
    ],
  ]) {
    const f = internalFixture(options);
    await assert.rejects(internalRead(f), error);
    assert.ok(f.calls.every((c) => c.method === 'GET'));
  }
});
