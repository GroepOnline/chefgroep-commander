import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';

async function rpc(url, sessionId, id, method, params = {}) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return { json: await res.json(), sessionId: res.headers.get('mcp-session-id') };
}

test('target.prepare is exposed only when a target fabric is explicitly injected', async () => {
  const calls = [];
  const targetFabric = {
    async prepare(input) {
      calls.push(input);
      return {
        target_id: 'ephemeral:daytona:box-1',
        lifecycle: 'ephemeral',
        provider: input.provider,
        profile: input.profile,
        name: input.name,
        state: 'started',
        disposable: false,
        capabilities: ['process.exec'],
        resources: { cpu: 2, memory: 4, disk: 8 },
        desired_resources: { cpu: 2, memory: 4, disk: 8 },
        provider_ref: { id: 'box-1', name: input.name },
        evidence: { provider: 'daytona', profile_match: true },
      };
    },
  };
  const gateway = createGateway({
    deviceId: 'gateway-control',
    cwd: os.tmpdir(),
    targetFabric,
  });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {});
    const listed = await rpc(url, init.sessionId, 2, 'tools/list');
    assert.deepEqual(
      listed.json.result.tools.map((tool) => tool.name),
      ['machine.devices', 'machine.run', 'machine.job', 'machine.lease', 'machine.workspace', 'machine.service', 'machine.screenshot', 'machine.task', 'target.prepare'],
    );

    const prepared = await rpc(url, init.sessionId, 3, 'tools/call', {
      name: 'target.prepare',
      arguments: {
        request_id: 'req-gw-1',
        provider: 'daytona',
        profile: 'ci',
        name: 'ci-req-gw-1',
        ttl_minutes: 30,
        secret_refs: ['grant://github/read-only'],
      },
    });
    assert.equal(prepared.json.result.structuredContent.target_id, 'ephemeral:daytona:box-1');
    assert.equal(calls.length, 1);
    assert.equal('device_id' in calls[0], false);
  } finally {
    await gateway.close();
  }
});

test('target.prepare remains absent when no target fabric is configured', async () => {
  const gateway = createGateway({ deviceId: 'gateway-control', cwd: os.tmpdir() });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {});
    const listed = await rpc(url, init.sessionId, 2, 'tools/list');
    assert.deepEqual(listed.json.result.tools.map((tool) => tool.name), ['machine.devices', 'machine.run', 'machine.job', 'machine.lease', 'machine.workspace', 'machine.service', 'machine.screenshot', 'machine.task']);
  } finally {
    await gateway.close();
  }
});
