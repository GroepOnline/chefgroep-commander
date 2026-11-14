import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';

async function mcp(url, { body, sessionId } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return { res, json: await res.json() };
}

test('the gateway hosts the serverless graph and still fails closed without device_id', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-graph-combo-'));
  const gw = createGateway({ deviceId: 'dev-graph', cwd, allowedDirectories: [cwd] });
  const { url } = await gw.listen();
  try {
    const described = await fetch(url.replace(/\/mcp$/, '/graph'));
    assert.equal(described.status, 200);
    const graph = await described.json();
    assert.equal(graph.schema, 'chefgroep.serverless-graph/v1');
    assert.equal(graph.host, 'gateway');
    assert.equal(graph.role, 'combo');
    assert.equal(graph.majority_serverless, true);
    assert.equal(graph.idle_invocation_cost, 0);
    assert.equal(graph.standing_cost_units, 1);
    const resident = graph.nodes.filter((node) => node.residency === 'resident');
    assert.ok(resident.length * 2 < graph.nodes.length);
    assert.deepEqual(
      resident.map((node) => node.id),
      ['commanderd']
    );
    assert.equal(graph.resident_leaf, 'commanderd');
    assert.equal(graph.source_graph_authority, false);

    const posted = await fetch(url.replace(/\/mcp$/, '/graph'), { method: 'POST' });
    assert.equal(posted.status, 405);

    const init = await mcp(url, {
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'graph-combo', version: '0' },
        },
      },
    });
    assert.equal(init.res.status, 200);
    const missing = await mcp(url, {
      sessionId: init.res.headers.get('mcp-session-id'),
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { command: 'true' } },
      },
    });
    assert.equal(missing.json.error.data.code, 'MISSING_DEVICE_ID');
    const pidOnly = await mcp(url, {
      sessionId: init.res.headers.get('mcp-session-id'),
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { command: 'true', pid: 9 } },
      },
    });
    assert.equal(pidOnly.json.error.data.code, 'PID_ONLY_ROUTING_FORBIDDEN');
    const pidZero = await mcp(url, {
      sessionId: init.res.headers.get('mcp-session-id'),
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { command: 'true', pid: 0 } },
      },
    });
    assert.equal(pidZero.json.error.data.code, 'PID_ONLY_ROUTING_FORBIDDEN');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
