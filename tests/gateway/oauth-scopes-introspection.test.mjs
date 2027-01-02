import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import {
  bearerChallenge,
  createOAuthAuthenticator,
  requiredOAuthScopes,
} from '../../packages/gateway/src/oauth.mjs';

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

test('Bearer challenge uses comma-separated HTTP authentication parameters', () => {
  const header = bearerChallenge({
    metadataUrl: `${ISSUER}/.well-known/oauth-protected-resource`,
    code: 'insufficient_scope',
    scope: 'commander:read commander:execute',
  });
  assert.equal(
    header,
    `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource", error="insufficient_scope", scope="commander:read commander:execute"`
  );
  assert.match(header, /^Bearer [a-z_]+="[^"]+"(?:, [a-z_]+="[^"]+")*$/);
  assert.equal(bearerChallenge({ code: null }), 'Bearer');
  assert.equal(bearerChallenge(), 'Bearer error="invalid_token"');
});

test('requiredOAuthScopes allows standard MCP notifications under commander:read and gateway returns HTTP 202', async (t) => {
  const notifications = [
    'notifications/cancelled',
    'notifications/progress',
    'notifications/roots/list_changed',
  ];
  for (const method of notifications) {
    assert.deepEqual(requiredOAuthScopes({ jsonrpc: '2.0', method }, []), ['commander:read']);
  }
  assert.equal(requiredOAuthScopes({ jsonrpc: '2.0', method: 'notifications/unknown' }, []), null);

  const fx = await fixture(t, {
    response: () => active('alice', 'commander:read'),
  });
  const session = await fx.start();
  for (const method of notifications) {
    const res = await request(fx.url, {
      token: 'alice',
      session,
      body: { jsonrpc: '2.0', method, params: {} },
    });
    assert.equal(res.status, 202, `${method} should succeed with HTTP 202`);
  }
  const unknown = await request(fx.url, {
    token: 'alice',
    session,
    body: { jsonrpc: '2.0', method: 'notifications/unknown', params: {} },
  });
  assert.equal(unknown.status, 202);
  assert.equal(await unknown.text(), '');
});

test('introspectRemote accepts single-element array aud claims and rejects mismatched or multi-element audiences', async () => {
  let audClaim = [RESOURCE];
  const auth = createOAuthAuthenticator(
    oauthOptions({
      fetchImpl: async () => Response.json(active('alice', 'commander:read', { aud: audClaim })),
    })
  );
  const ok = await auth.authenticate('Bearer single-array-aud-token'); // allowlist secret:Bearer single-array-aud-token
  assert.equal(ok.sub, 'alice');
  assert.deepEqual(ok.scopes, ['commander:read']);

  for (const badAud of [
    ['https://other.example/mcp'],
    [RESOURCE, 'https://other.example/mcp'],
    [],
    null,
    'https://other.example/mcp',
  ]) {
    audClaim = badAud;
    await assert.rejects(auth.authenticate('Bearer bad-aud-token'), { status: 401 });
  }
});
