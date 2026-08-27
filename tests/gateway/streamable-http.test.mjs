import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { requireDeviceAddress } from '../../packages/gateway/src/address.mjs';

async function mcp(url, { method, body, sessionId, origin } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (origin) headers.Origin = origin;
  const res = await fetch(url, {
    method: method || 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { res, text, json, sessionId: res.headers.get('mcp-session-id') };
}

test('PID-only addressing is rejected before HTTP', () => {
  assert.throws(
    () => requireDeviceAddress({ pid: 1234 }),
    /PID_ONLY_ROUTING_FORBIDDEN/,
  );
  const addr = requireDeviceAddress({ device_id: 'dev-a', session_id: 's1', job_id: 'j1' });
  assert.equal(addr.address, 'dev-a/s1/j1');
  assert.equal(addr.job_id, 'j1');
});

test('createGateway refuses non-loopback bind', () => {
  assert.throws(
    () => createGateway({ deviceId: 'dev-a', cwd: os.tmpdir(), host: '0.0.0.0' }),
    /not loopback/,
  );
});

test('ChatGPT-shaped Streamable HTTP: initialize, list, run with device affinity', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-'));
  process.env.CHEF_FAKE_SERVICE_TOKEN = 'should-never-reach-child';
  const gw = createGateway({ deviceId: 'dev-loopback', cwd, host: '127.0.0.1' });
  const { url, host } = await gw.listen();
  try {
    assert.equal(host, '127.0.0.1');

    const init = await mcp(url, {
      origin: 'https://chatgpt.com',
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'chatgpt', version: '0' },
        },
      },
    });
    assert.equal(init.res.status, 200);
    assert.ok(init.sessionId);
    assert.equal(init.json.result.serverInfo.name, 'chefgroep-commander-gateway');
    assert.equal(init.json.result.protocolVersion, '2025-06-18');
    assert.match(init.res.headers.get('access-control-allow-origin'), /chatgpt\.com/);

    const missingSid = await mcp(url, {
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    assert.equal(missingSid.res.status, 400);

    const listed = await mcp(url, {
      sessionId: init.sessionId,
      body: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
    });
    assert.equal(listed.res.status, 200);
    assert.deepEqual(
      listed.json.result.tools.map((t) => t.name),
      ['machine.run', 'machine.task'],
    );

    const noDevice = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { command: 'true', pid: 9 } },
      },
    });
    assert.match(noDevice.json.error.message, /PID_ONLY_ROUTING_FORBIDDEN|device_id/);

    const wrongDevice = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'someone-else', command: 'true' },
        },
      },
    });
    assert.equal(wrongDevice.json.error.data.code, 'UNKNOWN_DEVICE');

    const run = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: 'dev-loopback',
            session_id: 'chat-1',
            command: 'printf %s "ok:$CHEF_FAKE_SERVICE_TOKEN"',
          },
        },
      },
    });
    assert.equal(run.res.status, 200);
    const env = run.json.result.structuredContent;
    assert.equal(env.status, 'exited');
    assert.equal(env.exit_code, 0);
    assert.equal(env.stdout, 'ok:');
    assert.equal(env.device_id, 'dev-loopback');
    assert.equal(env.session_id, 'chat-1');
    assert.equal(env.protocol, 'chefgroep.commander.protocol.v1');
    assert.match(env.job_id, /^job_[0-9a-f]{32}$/);
    assert.equal(typeof env.pid, 'number');
    assert.equal(env.address, undefined);
  } finally {
    delete process.env.CHEF_FAKE_SERVICE_TOKEN;
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});


test('machine.run can use the native commanderd seam without changing MCP shape', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-gw-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const binary = path.join(cwd, 'fake-commanderd');
  await fs.writeFile(binary, `#!/usr/bin/env node
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  const input = JSON.parse(raw);
  process.stdout.write(JSON.stringify({ snapshot: {
    device_id: input.device_id, session_id: input.session_id, job_id: input.job_id,
    pid: process.pid, pgid: process.pid, state: 'exited', exit_code: 0, signal: null,
    stdout: 'native-gateway', stderr: '', stdout_cursor: 14, stderr_cursor: 0
  }, wait_reason: 'exit', duration_ms: 5 }));
});
`, { mode: 0o700 });
  const gw = createGateway({
    deviceId: 'dev-native-gw', cwd, persistDir, nativeCommanderdPath: binary,
    allowedDirectories: [cwd],
  });
  const { url } = await gw.listen();
  try {
    const init = await mcp(url, { body: {
      jsonrpc: '2.0', id: 20, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
      },
    } });
    const run = await mcp(url, { sessionId: init.sessionId, body: {
      jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'machine.run', arguments: {
        device_id: 'dev-native-gw', session_id: 'native-chat', command: 'printf ignored-by-fake',
      } },
    } });
    assert.equal(run.res.status, 200);
    const result = run.json.result.structuredContent;
    assert.equal(result.protocol, 'chefgroep.commander.protocol.v1');
    assert.equal(result.stdout, 'native-gateway');
    assert.equal(result.device_id, 'dev-native-gw');
    assert.equal(result.session_id, 'native-chat');
    assert.match(result.job_id, /^job_[0-9a-f]{32}$/);
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
