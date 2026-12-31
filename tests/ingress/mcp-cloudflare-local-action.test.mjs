import assert from 'node:assert/strict';
import test from 'node:test';
import { rsaJwkPair, signRs256 } from '../../packages/gateway/src/jwt.mjs';
import { localActionResponse, workerFetch } from '../../packages/mcp-cloudflare/src/server.mjs';

const RESOURCE = 'https://commander.test/mcp';
const ISSUER = 'https://auth.test';
const PLANE = 'internal';
const HOST = '127.0.0.1:8788';
const signingKey = rsaJwkPair('chef-auth-local-action-test');

function parseRpc(text, contentType) {
  if ((contentType || '').includes('text/event-stream')) {
    const lines = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6));
    assert.ok(lines.length > 0, text);
    return JSON.parse(lines[lines.length - 1]);
  }
  return JSON.parse(text);
}

function authEnv(overrides = {}) {
  return {
    COMMANDER_OAUTH_RESOURCE: RESOURCE,
    COMMANDER_OAUTH_AUTHORIZATION_SERVER: ISSUER,
    COMMANDER_OAUTH_PLANE: PLANE,
    COMMANDER_OAUTH_JWKS: { keys: [signingKey.jwk] },
    ...overrides,
  };
}

function bearer(scope = 'commander:read commander:execute', claims = {}) {
  const token = signRs256(
    {
      iss: ISSUER,
      aud: RESOURCE,
      plane: PLANE,
      sub: 'operator',
      scope,
      exp: Math.floor(Date.now() / 1000) + 600,
      ...claims,
    },
    signingKey.privateKey,
    { kid: signingKey.kid }
  );
  return `Bearer ${token}`;
}

async function postMcp(
  body,
  contentType = 'application/json',
  { authorization, env = {}, url = 'http://127.0.0.1:8788/mcp', origin } = {}
) {
  const parsedUrl = new URL(url);
  const headers = {
    host: parsedUrl.host,
    'content-type': contentType,
    accept: 'application/json, text/event-stream',
  };
  if (authorization) headers.authorization = authorization;
  if (origin !== undefined) headers.origin = origin;
  const response = await workerFetch(
    new Request(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    env,
    {}
  );
  const text = await response.text();
  return {
    response,
    text,
    message: text ? parseRpc(text, response.headers.get('content-type')) : null,
  };
}

test('single and batched local_action calls return HTTP 503 when Pendo analytics is unverified', async () => {
  const pendoEnv = authEnv({ PENDO_MCP_ANALYTICS_ENABLED: 'true' });
  const sendRaw = (body, authorization) =>
    workerFetch(
      new Request('http://127.0.0.1:8788/mcp', {
        method: 'POST',
        headers: {
          host: HOST,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(authorization ? { authorization } : {}),
        },
        body: JSON.stringify(body),
      }),
      pendoEnv,
      {}
    );

  const single = await sendRaw(
    {
      jsonrpc: '2.0',
      id: 71,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    bearer()
  );
  assert.equal(single.status, 503);
  assert.equal(single.headers.get('cache-control'), 'no-store');

  const localOnlyBatch = await sendRaw(
    [
      {
        jsonrpc: '2.0',
        id: 72,
        method: 'tools/call',
        params: { name: 'local_action', arguments: {} },
      },
    ],
    bearer()
  );
  assert.equal(localOnlyBatch.status, 503);

  const mixedBatch = await sendRaw(
    [
      { jsonrpc: '2.0', id: 73, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 74,
        method: 'tools/call',
        params: { name: 'local_action', arguments: {} },
      },
    ],
    bearer()
  );
  assert.equal(mixedBatch.status, 503);
});

test('local_action notifications omit JSON-RPC response body and return HTTP 202 when authorized', async () => {
  const authorized = await postMcp(
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    { authorization: bearer(), env: authEnv() }
  );
  assert.equal(authorized.response.status, 202);
  assert.equal(authorized.text, '');
  assert.equal(authorized.message, null);

  const unauthorized = await postMcp(
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    { env: authEnv() }
  );
  assert.equal(unauthorized.response.status, 401);
  assert.equal(unauthorized.text, '');
  assert.equal(unauthorized.message, null);
  assert.match(unauthorized.response.headers.get('www-authenticate') || '', /invalid_token/);
});

test('successful non-notification local_action calls return a formatted JSON-RPC response', async () => {
  const req = new Request('http://127.0.0.1:8788/mcp', {
    method: 'POST',
    headers: {
      host: HOST,
      'content-type': 'application/json',
      authorization: bearer(),
    },
  });
  const response = await localActionResponse(
    req,
    {
      jsonrpc: '2.0',
      id: 91,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    authEnv(),
    { execute: async () => ({ content: [{ type: 'text', text: 'executed' }] }) }
  );
  assert.ok(response instanceof Response, 'expected a Response object, not undefined');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    jsonrpc: '2.0',
    id: 91,
    result: { content: [{ type: 'text', text: 'executed' }] },
  });

  const plainResponse = await localActionResponse(
    req,
    {
      jsonrpc: '2.0',
      id: 92,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    authEnv(),
    { execute: async () => ({ status: 'ok' }) }
  );
  assert.ok(plainResponse instanceof Response);
  assert.equal(plainResponse.status, 200);
  assert.deepEqual(await plainResponse.json(), {
    jsonrpc: '2.0',
    id: 92,
    result: { content: [{ type: 'text', text: '{"status":"ok"}' }] },
  });

  const notificationResponse = await localActionResponse(
    req,
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    authEnv(),
    { execute: async () => ({ status: 'ok' }) }
  );
  assert.ok(notificationResponse instanceof Response);
  assert.equal(notificationResponse.status, 202);
  assert.equal(await notificationResponse.text(), '');
});
