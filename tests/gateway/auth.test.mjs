import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import {
  GatewayAuthError,
  bearerAuthorized,
  normalizeBearerToken,
} from '../../packages/gateway/src/auth.mjs';

const TOKEN = 'commander-test-token-0123456789abcdef';

async function request(url, { body, token, method = 'POST' } = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('bearer tokens are strict and compared exactly', () => {
  assert.equal(normalizeBearerToken(`  ${TOKEN}\n`), TOKEN);
  assert.throws(() => normalizeBearerToken('short'), GatewayAuthError);
  assert.throws(() => normalizeBearerToken('contains whitespace token 123456'), GatewayAuthError);
  assert.equal(bearerAuthorized(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(bearerAuthorized(`bearer ${TOKEN}`, TOKEN), true);
  assert.equal(bearerAuthorized(`bEaReR ${TOKEN}`, TOKEN), true);
  assert.equal(bearerAuthorized(`Bearers ${TOKEN}`, TOKEN), false);
  assert.equal(bearerAuthorized(`Bearer ${TOKEN}x`, TOKEN), false);
  assert.equal(bearerAuthorized(undefined, TOKEN), false);
  assert.equal(bearerAuthorized(undefined, null), true);
});
test('configured bearer protects only MCP surface', async () => {
  const gateway = createGateway({
    deviceId: 'dev_auth',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    bearerToken: TOKEN,
  });
  const listening = await gateway.listen();
  try {
    const options = await request(listening.url, { method: 'OPTIONS' });
    assert.equal(options.status, 204);
    const health = await fetch(listening.healthUrl);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).auth_required, true);
    const initBody = {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
    };
    const missing = await request(listening.url, { body: initBody });
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get('www-authenticate'), 'Bearer');
    const wrong = await request(listening.url, { body: initBody, token: `${TOKEN}x` });
    assert.equal(wrong.status, 401);
    const allowed = await request(listening.url, { body: initBody, token: TOKEN });
    assert.equal(allowed.status, 200);
    const result = await allowed.json();
    assert.equal(result.result.serverInfo.name, 'chefgroep-commander-gateway');
    assert.ok(allowed.headers.get('mcp-session-id'));
  } finally {
    await gateway.close();
  }
});
