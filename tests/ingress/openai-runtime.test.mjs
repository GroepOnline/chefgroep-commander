import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';
import { OpenAiTunnelRuntime } from '../../packages/ingress-openai-tunnel/src/runtime.mjs';
import { makeAdapterHarness } from './helpers.mjs';

async function rpc(url, sessionId, id, method, params = {}, bearerToken = null) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return { res, body: await res.json(), sessionId: res.headers.get('mcp-session-id') };
}

test('supervised start/status/health/ready/stop without zombie child', async () => {
  const harness = await makeAdapterHarness();
  const runtime = new OpenAiTunnelRuntime();
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  const started = await runtime.start();
  try {
    assert.equal(started.state, 'running');
    assert.equal(started.healthy, true);
    assert.equal(started.ready, true);
    assert.equal(started.version, '0.0.14');
    assert.ok(started.pid);
    const health = await runtime.health();
    assert.equal(health.healthy, true);
    const ready = await runtime.ready();
    assert.equal(ready.ready, true);
    const statusFile = JSON.parse(await fs.readFile(harness.statusFile, 'utf8'));
    assert.equal(statusFile.adapter_id, 'chatgpt-secure-mcp');
    assert.equal(statusFile.type, 'openai-secure-mcp-tunnel');
  } finally {
    const pid = runtime.snapshot().pid;
    await runtime.stop();
    assert.equal(runtime.snapshot().state, 'stopped');
    if (pid) {
      assert.throws(() => process.kill(pid, 0), /ESRCH/);
    }
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

test('unexpected exit reconnects with backoff and does not PID-restore', async () => {
  const harness = await makeAdapterHarness();
  const runtime = new OpenAiTunnelRuntime();
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  runtime._plan.env.FAKE_TUNNEL_CRASH_AFTER_MS = '250';
  await runtime.start();
  try {
    const firstPid = runtime.snapshot().pid;
    await new Promise((resolve) => setTimeout(resolve, 800));
    const snap = runtime.snapshot();
    assert.ok(snap.reconnect_count >= 1);
    assert.notEqual(snap.pid, firstPid);
    assert.notEqual(snap.state, 'stopped');
    assert.equal(snap.last_error_class, 'reconnect');
  } finally {
    await runtime.stop();
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

test('ChatGPT path uses existing gateway MCP; two devices stay explicit; restart does not duplicate tasks', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-ingress-gw-'));
  const bearerToken = 'ingress-gateway-token-0123456789abcdef';
  const fakeAgent = path.join(cwd, 'fake-agent');
  await fs.writeFile(fakeAgent, '#!/bin/sh\nsleep 0.4\nprintf async-ok\n', { mode: 0o700 });
  const forwarded = [];
  const remoteRouter = {
    size: 1,
    has: (deviceId) => deviceId === 'dev_b',
    forward: async (deviceId, msg) => {
      forwarded.push({ deviceId, msg });
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { structuredContent: { device_id: deviceId, status: 'exited' }, isError: false },
      };
    },
  };
  const gateway = createGateway({
    deviceId: 'dev_a',
    cwd,
    allowedDirectories: [cwd],
    host: '127.0.0.1',
    remoteRouter,
    agentBinaries: { cursor: fakeAgent },
    bearerToken,
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd] }),
  });
  const listening = await gateway.listen();
  const harness = await makeAdapterHarness({ mcp_url: listening.url });
  const runtime = new OpenAiTunnelRuntime();
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  await runtime.start();
  try {
    const init = await rpc(listening.url, null, 1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'chatgpt', version: '0' },
    }, bearerToken);
    assert.equal(init.res.status, 200);
    assert.equal(init.body.result.serverInfo.name, 'chefgroep-commander-gateway');
    const listed = await rpc(listening.url, init.sessionId, 2, 'tools/list', {}, bearerToken);
    assert.deepEqual(
      listed.body.result.tools.map((tool) => tool.name),
      ['machine.devices', 'machine.run', 'machine.job', 'machine.lease', 'machine.workspace', 'machine.service', 'machine.screenshot', 'machine.task'],
    );
    const missingDevice = await rpc(listening.url, init.sessionId, 3, 'tools/call', {
      name: 'machine.run',
      arguments: { command: 'true' },
    }, bearerToken);
    assert.match(missingDevice.body.error.message, /device_id/);
    const onA = await rpc(listening.url, init.sessionId, 4, 'tools/call', {
      name: 'machine.run',
      arguments: { device_id: 'dev_a', execution_mode: 'exec', executable: process.execPath, argv: ['-e', 'process.stdout.write("a-ok")'] },
    }, bearerToken);
    assert.ok(onA.body.result, `machine.run local response: ${JSON.stringify(onA.body)}`);
    assert.equal(onA.body.result.structuredContent.device_id, 'dev_a');
    assert.equal(onA.body.result.structuredContent.stdout, 'a-ok');
    const onB = await rpc(listening.url, init.sessionId, 5, 'tools/call', {
      name: 'machine.run',
      arguments: { device_id: 'dev_b', execution_mode: 'exec', executable: process.execPath, argv: ['-e', 'process.stdout.write("b-ok")'] },
    }, bearerToken);
    assert.equal(onB.body.result.structuredContent.device_id, 'dev_b');
    assert.equal(forwarded.length, 1);

    const started = await rpc(listening.url, init.sessionId, 6, 'tools/call', {
      name: 'machine.task',
      arguments: { device_id: 'dev_a', action: 'start', agent_type: 'cursor', prompt: 'hold', cwd },
    }, bearerToken);
    const taskId = started.body.result.structuredContent.task_id;
    await runtime.restart();
    const after = await rpc(listening.url, init.sessionId, 7, 'tools/call', {
      name: 'machine.task',
      arguments: { device_id: 'dev_a', action: 'status', task_id: taskId },
    }, bearerToken);
    assert.equal(after.body.result.structuredContent.task_id, taskId);
    assert.ok(['running', 'done'].includes(after.body.result.structuredContent.status));
    assert.equal(runtime.snapshot().state, 'running');
  } finally {
    await runtime.stop();
    await gateway.close();
    await fs.rm(harness.root, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});


test('runtime probes honor injected fetch for startup, health, and ready', async () => {
  const harness = await makeAdapterHarness();
  const seen = [];
  const runtime = new OpenAiTunnelRuntime({
    fetchImpl: async (url, options) => {
      seen.push(String(url));
      return fetch(url, options);
    },
  });
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  await runtime.start();
  try {
    assert.ok(seen.some((url) => url.endsWith('/healthz')));
    assert.ok(seen.some((url) => url.endsWith('/readyz')));
    const before = seen.length;
    assert.equal((await runtime.health()).healthy, true);
    assert.equal((await runtime.ready()).ready, true);
    assert.ok(seen.length >= before + 2);
  } finally {
    await runtime.stop();
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

test('runtime probes remain fail-closed when injected fetch returns non-ok', async () => {
  const runtime = new OpenAiTunnelRuntime({
    fetchImpl: async () => new Response('down', { status: 503 }),
  });
  runtime._adapter = { health_listen_addr: '127.0.0.1:1' };
  assert.equal((await runtime.health()).healthy, false);
  assert.equal((await runtime.ready()).ready, false);
});

test('start() distinguishes unloaded runtime from read-only load (buildPlan: false)', async () => {
  const unloaded = new OpenAiTunnelRuntime();
  await assert.rejects(() => unloaded.start(), (err) => {
    assert.equal(err.code, 'NOT_LOADED');
    assert.match(err.message, /runtime not loaded/i);
    return true;
  });

  const harness = await makeAdapterHarness();
  try {
    const runtime = new OpenAiTunnelRuntime();
    await runtime.load(harness.config, {
      platform: process.platform,
      arch: process.arch,
      buildPlan: false,
    });
    await assert.rejects(() => runtime.start(), (err) => {
      assert.equal(err.code, 'PLAN_NOT_BUILT');
      assert.match(err.message, /read-only|buildPlan/i);
      return true;
    });
  } finally {
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

test('stop() still invokes runtimes stop for managed runtime even when loaded with buildPlan: false', async () => {
  const harness = await makeAdapterHarness({ supervision: 'managed-runtime' });
  const stopCalls = [];
  const runtime = new OpenAiTunnelRuntime({
    spawnSyncImpl: (cmd, args, opts) => {
      if (args?.[0] === 'runtimes' && args?.[1] === 'stop') {
        stopCalls.push({ cmd, args, env: opts?.env });
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args?.includes('--version')) {
        return { status: 0, stdout: 'tunnel-client version 0.0.14\n', stderr: '' };
      }
      if (args?.[0] === 'runtimes' && args?.[1] === '--help') {
        return { status: 0, stdout: 'runtimes connect|status|stop\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  try {
    await runtime.load(harness.config, {
      platform: process.platform,
      arch: process.arch,
      buildPlan: false,
    });
    const snap = await runtime.stop();
    assert.equal(snap.state, 'stopped');
    assert.equal(stopCalls.length, 1);
    assert.deepEqual(stopCalls[0].args, ['runtimes', 'stop', runtime.adapter.alias]);
    assert.ok(stopCalls[0].env?.CONTROL_PLANE_TUNNEL_ID);
  } finally {
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

test('stop() after buildPlan: false still stops managed runtime when status_file has .. and gateway bearer is set', async () => {
  const harness = await makeAdapterHarness({ supervision: 'managed-runtime' });
  const stopCalls = [];
  const runtime = new OpenAiTunnelRuntime({
    spawnSyncImpl: (cmd, args, opts) => {
      if (args?.[0] === 'runtimes' && args?.[1] === 'stop') {
        stopCalls.push({ cmd, args, env: opts?.env });
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args?.includes('--version')) {
        return { status: 0, stdout: 'tunnel-client version 0.0.14\n', stderr: '' };
      }
      if (args?.[0] === 'runtimes' && args?.[1] === '--help') {
        return { status: 0, stdout: 'runtimes connect|status|stop\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  try {
    const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
    await fs.writeFile(bearerFile, 'test-bearer-token-0123456789abcdef\n', { mode: 0o600 });
    harness.adapter.secrets.gateway_bearer_file = bearerFile;
    harness.adapter.status_file = path.join(harness.root, 'nested', '..', 'status.json');

    await runtime.load(harness.config, {
      platform: process.platform,
      arch: process.arch,
      buildPlan: false,
    });
    const snap = await runtime.stop();
    assert.equal(snap.state, 'stopped');
    assert.equal(stopCalls.length, 1);
    assert.deepEqual(stopCalls[0].args, ['runtimes', 'stop', runtime.adapter.alias]);
    assert.ok(stopCalls[0].env?.CONTROL_PLANE_TUNNEL_ID);
    assert.equal(stopCalls[0].env?.CONTROL_PLANE_API_KEY, `file:${harness.adapter.secrets.api_key_file}`);
  } finally {
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});
