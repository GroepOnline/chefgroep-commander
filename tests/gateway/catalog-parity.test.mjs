// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AuditStore } from '../../packages/audit/src/index.js';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy, capabilitiesFromAllowlist } from '../../packages/policy/src/index.js';
import { decodeRunResult, RUN_RESULT_REQUIRED } from '../../packages/protocol/src/index.js';

async function mcp(url, { body, sessionId } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = await res.json();
  return { res, json, sessionId: res.headers.get('mcp-session-id') };
}

async function initialize(url) {
  const init = await mcp(url, {
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      },
    },
  });
  assert.equal(init.res.status, 200);
  return init.sessionId;
}

async function fakeNativeSupervisor(cwd, stdoutText = 'native-gateway') {
  await fs.writeFile(path.join(cwd, 'package.json'), '{"type":"module"}');
  const binary = path.join(cwd, 'fake-commanderd.cjs');
  await fs.writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
const statePath = args[args.indexOf('--state') + 1];
const deviceId = args[args.indexOf('--device') + 1];
let runtime = { schema_version: 1, device_id: deviceId, sessions: [], jobs: [], tasks: [] };
try { runtime = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}
const snapshots = new Map();
function persist() {
  fs.mkdirSync(require('node:path').dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(runtime));
}
function reply(value) { process.stdout.write(JSON.stringify(value) + '\\n'); }
reply({ event: 'ready', device_id: deviceId, reconcile: { jobs_checked: 0, process_groups_killed: 0, jobs_lost: 0, tasks_lost: 0 } });
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.action === 'spawn') {
    const snapshot = {
      device_id: deviceId, session_id: req.session_id, job_id: req.job_id,
      pid: process.pid, pgid: process.pid, state: 'exited', exit_code: 0, signal: null,
      stdout: ${JSON.stringify(stdoutText)}, stderr: '', stdout_cursor: ${stdoutText.length}, stderr_cursor: 0
    };
    snapshots.set(req.job_id, snapshot);
    runtime.jobs = runtime.jobs || [];
    runtime.jobs.push({
      job_id: req.job_id, session_id: req.session_id, pid: process.pid, pgid: process.pid,
      state: 'exited', exit_code: 0, signal: null, runtime_owner: 'commanderd',
      reason: 'fake-native-supervisor', updated_at_ms: Date.now()
    });
    persist();
    reply({ id: req.id, ok: true, snapshot });
    return;
  }
  if (req.action === 'snapshot') {
    reply({ id: req.id, ok: true, snapshot: snapshots.get(req.job_id) });
    return;
  }
  if (req.action === 'stdin_close') {
    const snapshot = snapshots.get(req.job_id);
    reply({ id: req.id, ok: true, snapshot });
    return;
  }
  if (req.action === 'cancel') {
    const snapshot = snapshots.get(req.job_id);
    if (snapshot) snapshot.state = 'cancelled';
    reply({ id: req.id, ok: true, snapshot });
    return;
  }
  if (req.action === 'runtime') {
    reply({ id: req.id, ok: true, runtime });
    return;
  }
  if (req.action === 'shutdown') {
    reply({ id: req.id, ok: true, cancelled_jobs: 0 });
    setImmediate(() => process.exit(0));
    return;
  }
  reply({ id: req.id, ok: false, error: 'unsupported action ' + req.action });
});
`, { mode: 0o700 });
  return binary;
}

test('tools/list stays on the first-party production catalog and unknown donor tools fail', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-catalog-'));
  const gw = createGateway({ deviceId: 'dev-catalog', cwd, allowedDirectories: [cwd] });
  const { url } = await gw.listen();
  try {
    const sessionId = await initialize(url);
    const listed = await mcp(url, {
      sessionId,
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    assert.deepEqual(
      listed.json.result.tools.map((t) => t.name),
      ['machine.run', 'machine.job', 'machine.lease', 'machine.workspace', 'machine.service', 'machine.screenshot', 'machine.task'],
    );
    const unknown = await mcp(url, {
      sessionId,
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'start_process', arguments: { device_id: 'dev-catalog', command: 'true' } },
      },
    });
    assert.equal(unknown.json.error.code, -32601);
    assert.match(unknown.json.error.message, /Unknown tool: start_process/);
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('machine.run without device_id fails closed; PID-only is forbidden', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-addr-'));
  const gw = createGateway({ deviceId: 'dev-addr', cwd, allowedDirectories: [cwd] });
  const { url } = await gw.listen();
  try {
    const sessionId = await initialize(url);
    const missing = await mcp(url, {
      sessionId,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { command: 'true' } },
      },
    });
    assert.equal(missing.json.error.data.code, 'MISSING_DEVICE_ID');
    const pidOnly = await mcp(url, {
      sessionId,
      body: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { command: 'true', pid: 9 } },
      },
    });
    assert.equal(pidOnly.json.error.data.code, 'PID_ONLY_ROUTING_FORBIDDEN');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('machine.run capability deny is POLICY_DENIED, not a blocked-command string', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-deny-'));
  const policy = new Policy({
    class: 'sandboxed',
    principal: { id: 'gw-deny', kind: 'chatgpt' },
    allowedDirectories: [cwd],
    capabilities: ['network.egress:none', ...capabilitiesFromAllowlist([cwd])],
    blockedCommands: ['printf'],
  });
  const gw = createGateway({
    deviceId: 'dev-deny',
    cwd,
    allowedDirectories: [cwd],
    taskPolicy: policy,
  });
  const { url } = await gw.listen();
  try {
    const sessionId = await initialize(url);
    const denied = await mcp(url, {
      sessionId,
      body: {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'dev-deny', session_id: 'deny', command: 'printf blocked-ux-only' },
        },
      },
    });
    assert.equal(denied.json.error.data.code, 'POLICY_DENIED');
    assert.doesNotMatch(denied.json.error.message, /Command not allowed|blockedCommands/i);
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('blockedCommands is UX-only on HTTP machine.run', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-ux-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const gw = createGateway({
    deviceId: 'dev-ux',
    cwd,
    persistDir,
    allowedDirectories: [cwd],
    taskPolicy: Policy.sandboxed({
      principal: { id: 'gw-ux', kind: 'chatgpt' },
      allowedDirectories: [cwd],
      capabilities: ['process.shell'],
      blockedCommands: ['printf'],
    }),
  });
  const { url } = await gw.listen();
  try {
    const sessionId = await initialize(url);
    const run = await mcp(url, {
      sessionId,
      body: {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'dev-ux', session_id: 'ux', command: 'printf allowed' },
        },
      },
    });
    assert.equal(run.res.status, 200);
    const decoded = decodeRunResult(run.json.result.structuredContent);
    assert.equal(decoded.status, 'exited');
    assert.equal(decoded.stdout, 'allowed');
    assert.match(decoded.audit_id, /^aud_[0-9a-f]{32}$/);
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('Node fallback and native machine.run share RunResult fields; pid may differ', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-parity-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const nativeDir = path.join(cwd, 'native');
  await fs.mkdir(nativeDir, { recursive: true });
  const nativePersist = path.join(nativeDir, 'state');
  await fs.mkdir(nativePersist, { recursive: true });
  const binary = await fakeNativeSupervisor(nativeDir, 'native-gateway');
  const nodeGw = createGateway({
    deviceId: 'dev-node-parity',
    cwd,
    persistDir,
    allowedDirectories: [cwd],
    taskPolicy: Policy.sandboxed({ principal: { id: 'gateway-machine-task', kind: 'chatgpt' }, allowedDirectories: [cwd], capabilities: ['process.shell'] }),
  });
  const nativeGw = createGateway({
    deviceId: 'dev-native-parity',
    cwd: nativeDir,
    persistDir: nativePersist,
    nativeCommanderdPath: binary,
    allowedDirectories: [nativeDir],
    taskPolicy: Policy.sandboxed({ principal: { id: 'gateway-machine-task', kind: 'chatgpt' }, allowedDirectories: [nativeDir], capabilities: ['process.shell'] }),
  });
  const nodeUrl = (await nodeGw.listen()).url;
  const nativeUrl = (await nativeGw.listen()).url;
  try {
    const nodeSid = await initialize(nodeUrl);
    const nativeSid = await initialize(nativeUrl);
    const nodeRun = await mcp(nodeUrl, {
      sessionId: nodeSid,
      body: {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'dev-node-parity', session_id: 'parity', command: 'printf hello' },
        },
      },
    });
    const nativeRun = await mcp(nativeUrl, {
      sessionId: nativeSid,
      body: {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: 'dev-native-parity',
            session_id: 'parity',
            command: 'printf ignored-by-fake',
          },
        },
      },
    });
    assert.equal(nodeRun.res.status, 200);
    assert.equal(nativeRun.res.status, 200);
    const node = decodeRunResult(nodeRun.json.result.structuredContent);
    const native = decodeRunResult(nativeRun.json.result.structuredContent);
    for (const key of RUN_RESULT_REQUIRED) {
      assert.ok(key in node, `node missing ${key}`);
      assert.ok(key in native, `native missing ${key}`);
    }
    assert.equal(node.status, 'exited');
    assert.equal(native.status, 'exited');
    assert.equal(typeof node.stdout_cursor, 'number');
    assert.equal(typeof native.stdout_cursor, 'number');
    assert.equal(typeof node.stderr_cursor, 'number');
    assert.equal(typeof native.stderr_cursor, 'number');
    assert.match(node.audit_id, /^aud_[0-9a-f]{32}$/);
    assert.match(native.audit_id, /^aud_[0-9a-f]{32}$/);
    const nativeAudit = new AuditStore({ path: path.join(nativePersist, 'audit.sqlite') });
    try {
      assert.equal(nativeAudit.head().principal, 'gateway-machine-task');
    } finally {
      nativeAudit.close();
    }
    assert.equal(typeof node.pid, 'number');
    assert.equal(typeof native.pid, 'number');
  } finally {
    await nodeGw.close();
    await nativeGw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
