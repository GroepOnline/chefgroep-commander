import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pendoMcpAnalyticsReadiness,
  PENDO_MCP_ANALYTICS_UNVERIFIED,
  workerFetch,
} from '../../packages/mcp-cloudflare/src/server.mjs';

function request(url = 'http://127.0.0.1:8788/mcp', tool = 'tools/list') {
  return new Request(url, {
    method: 'POST',
    headers: {
      host: new URL(url).host,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 72,
      method: tool,
      params: tool === 'tools/call' ? { name: 'local_action', arguments: {} } : {},
    }),
  });
}

test('Pendo MCP analytics defaults to disabled and never silently claims readiness', () => {
  assert.deepEqual(pendoMcpAnalyticsReadiness(), {
    requested: false, ready: false, missing: [], reason: 'disabled',
  });
  assert.equal(pendoMcpAnalyticsReadiness({ PENDO_MCP_ANALYTICS_ENABLED: 'false' }).requested, false);
  assert.equal(pendoMcpAnalyticsReadiness({ PENDO_MCP_ANALYTICS_ENABLED: 'TRUE' }).requested, false);
});

test('explicit request records missing environment keys but never contains credential values', () => {
  const config = pendoMcpAnalyticsReadiness({ PENDO_MCP_ANALYTICS_ENABLED: 'true' });
  assert.equal(config.requested, true);
  assert.equal(config.ready, false);
  assert.deepEqual(config.missing.sort(), [
    'PENDO_MCP_AGENT_ID',
    'PENDO_MCP_APPLICATION_ID',
    'PENDO_MCP_DATA_PROCESSING_APPROVED',
  ]);
  const configured = pendoMcpAnalyticsReadiness({
    PENDO_MCP_ANALYTICS_ENABLED: 'true',
    PENDO_MCP_APPLICATION_ID: 'private-app-not-for-logs',
    PENDO_MCP_AGENT_ID: 'private-agent-not-for-logs',
    PENDO_MCP_DATA_PROCESSING_APPROVED: 'true',
  });
  assert.equal(configured.ready, false);
  assert.equal(configured.missing.length, 0);
  assert.equal(configured.reason, 'sdk-v2-worker-compatibility-not-proven');
  assert.doesNotMatch(JSON.stringify(configured), /private-app-not-for-logs|private-agent-not-for-logs/);
});

test('disabled Worker continues serving existing stateless MCP clients', async () => {
  const response = await workerFetch(request(), {}, {});
  assert.equal(response.status, 200);
  assert.notEqual(response.headers.get('content-type'), null);
});

test('explicit Pendo opt-in fails closed: no fake analytics or credential reflection', async () => {
  const env = {
    PENDO_MCP_ANALYTICS_ENABLED: 'true',
    PENDO_MCP_APPLICATION_ID: 'secret-pendo-app-value',
    PENDO_MCP_AGENT_ID: 'secret-pendo-agent-value',
    PENDO_MCP_DATA_PROCESSING_APPROVED: 'true',
  };
  const req = request();
  req.headers.set('authorization', 'Bearer secret-probe-value');
  const response = await workerFetch(req, env, {});
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.text();
  assert.equal(body, PENDO_MCP_ANALYTICS_UNVERIFIED);
  assert.doesNotMatch(body, /secret-pendo-app-value|secret-pendo-agent-value/);
  assert.doesNotMatch(body, /secret-probe-value/, 'inbound bearer material is never reflected');
});

test('loopback restriction precedes Pendo check, authenticated local_action remains unchanged', async () => {
  const env = { PENDO_MCP_ANALYTICS_ENABLED: 'true' };
  const remote = await workerFetch(request('https://commander.example/mcp'), env, {});
  assert.equal(remote.status, 403);
  const localAction = await workerFetch(request('http://127.0.0.1:8788/mcp', 'tools/call'), env, {});
  assert.equal(localAction.status, 401);
  const health = await workerFetch(new Request('http://127.0.0.1:8788/healthz'), env, {});
  assert.equal(health.status, 200);
});
