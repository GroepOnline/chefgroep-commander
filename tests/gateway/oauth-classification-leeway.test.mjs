import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import {
  classifyOAuthOperation,
  createOAuthAuthenticator,
} from '../../packages/gateway/src/oauth.mjs';
import { rsaJwkPair, signRs256 } from '../../packages/gateway/src/jwt.mjs';

const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://identity.example';
const SERVICE_TOKEN = crypto.randomBytes(32).toString('base64url');
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };

function oauthOptions(overrides = {}) {
  return {
    resource: RESOURCE,
    authorizationServer: ISSUER,
    introspectionUrl: `${ISSUER}/v1/introspect`,
    serviceToken: SERVICE_TOKEN,
    plane: 'internal',
    ...overrides,
  };
}

function active(sub = 'alice', scope = 'commander:read commander:execute', overrides = {}) {
  return {
    active: true,
    sub,
    plane: 'internal',
    scope,
    aud: RESOURCE,
    exp: Math.floor(Date.now() / 1000) + 300,
    ...overrides,
  };
}

function jwtClaims(sub = 'alice', extra = {}) {
  return {
    iss: ISSUER,
    aud: RESOURCE,
    sub,
    plane: 'internal',
    scope: 'commander:read commander:execute',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...extra,
  };
}

async function request(url, { token, session, body = initialize, method = 'POST' } = {}) {
  return fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(session ? { 'Mcp-Session-Id': session } : {}),
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
}

async function fixture(t, { response = () => active(), ...options } = {}) {
  const calls = [];
  const oauth = oauthOptions({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      assert.equal(url, `${ISSUER}/v1/introspect`);
      assert.equal(init.headers.Authorization, `Bearer ${SERVICE_TOKEN}`);
      assert.equal(init.redirect, 'error');
      assert.equal(body.resource, RESOURCE);
      const result = await response(body.token);
      return result instanceof Response ? result : Response.json(result);
    },
  });
  const gateway = createGateway({ deviceId: 'oauth-device', cwd: os.tmpdir(), oauth, ...options });
  const address = await gateway.listen();
  t.after(() => gateway.close());
  async function start(token = 'alice') {
    const res = await request(address.url, { token });
    assert.equal(res.status, 200);
    return res.headers.get('mcp-session-id');
  }
  return { ...address, calls, start };
}

test('unsupported MCP methods, unknown tools, and invalid actions return JSON-RPC errors or 202 instead of HTTP 403 insufficient_scope', async (t) => {
  const f = await fixture(t, {
    response: () => active('reader', 'commander:read'),
  });
  const session = await f.start('reader');

  const unsupportedMethod = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 43,
      method: 'prompts/list',
      params: {},
    },
  });
  assert.equal(unsupportedMethod.status, 200);
  assert.equal(unsupportedMethod.headers.get('www-authenticate'), null);
  const unsupportedBody = await unsupportedMethod.json();
  assert.equal(unsupportedBody.id, 43);
  assert.equal(unsupportedBody.error.code, -32601);

  const unsupportedNotification = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      method: 'notifications/unknown',
      params: {},
    },
  });
  assert.equal(unsupportedNotification.status, 202);
  assert.equal(await unsupportedNotification.text(), '');

  const unknownTool = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 44,
      method: 'tools/call',
      params: { name: 'nonexistent.tool', arguments: {} },
    },
  });
  assert.equal(unknownTool.status, 200);
  const unknownToolBody = await unknownTool.json();
  assert.equal(unknownToolBody.id, 44);
  assert.equal(unknownToolBody.error.code, -32601);

  const invalidAction = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 45,
      method: 'tools/call',
      params: { name: 'machine.job', arguments: { device_id: 'oauth-device', action: 'bogus' } },
    },
  });
  assert.equal(invalidAction.status, 200);
  const invalidActionBody = await invalidAction.json();
  assert.equal(invalidActionBody.id, 45);
  assert.equal(invalidActionBody.error.code, -32602);
});

test('missing commander:read still fails closed with HTTP 403 insufficient_scope before method classification', async (t) => {
  const f = await fixture(t, {
    response: () => active('alice', 'commander:execute'),
  });
  const res = await request(f.url, {
    token: 'no-read',
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'prompts/list',
      params: {},
    },
  });
  assert.equal(res.status, 403);
  assert.match(res.headers.get('www-authenticate'), /insufficient_scope/);
  assert.match(res.headers.get('www-authenticate'), /scope="commander:read"/);
});

test('unclassified catalog tools fail closed with HTTP 403 and omit WWW-Authenticate', async (t) => {
  const f = await fixture(t, {
    response: () => active('alice', 'commander:read commander:execute'),
    classifyOAuthOperation: (message, catalog) => {
      if (message?.method === 'tools/call' && message.params?.name === 'unclassified.tool') {
        return { status: 'unclassified_tool' };
      }
      return classifyOAuthOperation(message, catalog);
    },
  });
  const session = await f.start();
  const res = await request(f.url, {
    token: 'alice',
    session,
    body: {
      jsonrpc: '2.0',
      id: 50,
      method: 'tools/call',
      params: { name: 'unclassified.tool', arguments: {} },
    },
  });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('www-authenticate'), null);
  assert.deepEqual(await res.json(), { error: 'unsupported OAuth operation' });
});

test('classifyOAuthOperation distinguishes unknown methods, tools, actions, unclassified tools, and allowed scopes', () => {
  const catalog = [
    { name: 'machine.job', annotations: { readOnlyHint: false } },
    { name: 'new.tool', annotations: { readOnlyHint: false } },
    { name: 'readonly.tool', annotations: { readOnlyHint: true } },
  ];
  assert.deepEqual(classifyOAuthOperation({ method: 'prompts/list' }, catalog), {
    status: 'unknown_method',
  });
  assert.deepEqual(
    classifyOAuthOperation({ method: 'tools/call', params: { name: 'missing.tool' } }, catalog),
    { status: 'unknown_tool' }
  );
  assert.deepEqual(
    classifyOAuthOperation(
      { method: 'tools/call', params: { name: 'machine.job', arguments: { action: 'bogus' } } },
      catalog
    ),
    { status: 'unknown_action' }
  );
  assert.deepEqual(
    classifyOAuthOperation({ method: 'tools/call', params: { name: 'new.tool' } }, catalog),
    { status: 'unclassified_tool' }
  );
  assert.deepEqual(
    classifyOAuthOperation({ method: 'tools/call', params: { name: 'readonly.tool' } }, catalog),
    { status: 'allowed', scopes: ['commander:read'] }
  );
});

test('JWKS authentication enforces bounded clock-skew leeway on nbf and iat while keeping exp strict', async () => {
  const pair = rsaJwkPair();
  const seconds = Math.floor(Date.now() / 1000);
  const makeAuth = (clockSkewSeconds) =>
    createOAuthAuthenticator({
      resource: RESOURCE,
      authorizationServer: ISSUER,
      plane: 'internal',
      jwks: { keys: [pair.jwk] },
      now: () => seconds * 1000,
      ...(clockSkewSeconds !== undefined ? { clockSkewSeconds } : {}),
    });

  // Default 30-second clock-skew leeway on nbf and iat.
  const defaultAuth = makeAuth(undefined);
  const tokenWith = (overrides) =>
    signRs256(jwtClaims('alice', { exp: seconds + 7200, ...overrides }), pair.privateKey, {
      kid: pair.kid,
    });
  for (const nbf of [seconds, seconds - 1, seconds + 1, seconds + 30, undefined]) {
    assert.equal((await defaultAuth.authenticate(`Bearer ${tokenWith({ nbf })}`)).sub, 'alice');
  }
  for (const nbf of [seconds + 31, seconds + 3600, String(seconds), null, false, {}]) {
    await assert.rejects(defaultAuth.authenticate(`Bearer ${tokenWith({ nbf })}`), { status: 401 });
  }
  for (const iat of [seconds, seconds - 1, seconds + 1, seconds + 30, undefined]) {
    assert.equal((await defaultAuth.authenticate(`Bearer ${tokenWith({ iat })}`)).sub, 'alice');
  }
  for (const iat of [seconds + 31, seconds + 3600, String(seconds), null, false, {}]) {
    await assert.rejects(defaultAuth.authenticate(`Bearer ${tokenWith({ iat })}`), { status: 401 });
  }
  // exp remains strictly enforced (exp <= nowSeconds is rejected even with leeway).
  await assert.rejects(defaultAuth.authenticate(`Bearer ${tokenWith({ exp: seconds })}`), {
    status: 401,
  });
  assert.equal(
    (await defaultAuth.authenticate(`Bearer ${tokenWith({ exp: seconds + 1 })}`)).sub,
    'alice'
  );

  // Strict mode (clockSkewSeconds: 0) rejects any future nbf or iat.
  const strictAuth = makeAuth(0);
  await assert.rejects(strictAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds + 1 })}`), {
    status: 401,
  });
  await assert.rejects(strictAuth.authenticate(`Bearer ${tokenWith({ iat: seconds + 1 })}`), {
    status: 401,
  });
  assert.equal(
    (await strictAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds, iat: seconds })}`)).sub,
    'alice'
  );

  // Upper bound (clockSkewSeconds: 300) is accepted; out-of-range or non-integer values throw GatewayAuthError.
  const maxSkewAuth = makeAuth(300);
  assert.equal(
    (await maxSkewAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds + 300 })}`)).sub,
    'alice'
  );
  await assert.rejects(maxSkewAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds + 301 })}`), {
    status: 401,
  });
  for (const invalid of [-1, 301, 1.5, '30', null, NaN, Infinity]) {
    assert.throws(() => makeAuth(invalid), { name: 'GatewayAuthError' });
  }
});
