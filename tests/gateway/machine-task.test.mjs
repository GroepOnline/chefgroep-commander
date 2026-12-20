import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { createGateway } from '../../packages/gateway/src/server.mjs';

async function rpc(url, sessionId, id, method, params = {}) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return { res, body: await res.json(), sessionId: res.headers.get('mcp-session-id') };
}

test('machine.task runs through TaskRunner, JobSupervisor and MCP policy', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-task-gw-'));
  const fakeAgent = path.join(cwd, 'fake-agent');
  await fs.writeFile(fakeAgent, '#!/bin/sh\nprintf task-ok\n', { mode: 0o700 });
  const gw = createGateway({
    deviceId: 'dev-task',
    cwd,
    allowedDirectories: [cwd],
    agentBinaries: { cursor: fakeAgent },
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd] }),
  });
  const { url } = await gw.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    assert.equal(init.res.status, 200);
    const sessionId = init.sessionId;

    const run = await rpc(url, sessionId, 2, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-task',
        agent_type: 'cursor',
        prompt: 'perform bounded test task',
        cwd,
        timeout_ms: 5000,
      },
    });
    assert.equal(run.res.status, 200);
    const task = run.body.result.structuredContent;
    assert.equal(task.status, 'done');
    assert.equal(task.agent_type, 'cursor');
    assert.equal(task.result.stdout, 'task-ok');
    assert.equal(task.evidence.device_id, 'dev-task');
    assert.match(task.evidence.session_id, /^ses_/);
    assert.match(task.evidence.job_id, /^job_/);
    assert.equal(run.body.result.isError, false);

    const denied = await rpc(url, sessionId, 3, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-task',
        agent_type: 'cursor',
        prompt: 'escape cwd',
        cwd: path.dirname(cwd),
      },
    });
    assert.equal(denied.body.error.data.code, 'POLICY_DENIED');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('machine.task start/status/cancel preserves legacy queue semantics without a queue', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-task-life-gw-'));
  const fakeAgent = path.join(cwd, 'fake-agent');
  // Keep the fake agent running until the status check has actually observed it.
  const hold = path.join(cwd, 'hold');
  await fs.writeFile(hold, '');
  await fs.writeFile(
    fakeAgent,
    '#!/bin/sh\nwhile [ -f hold ]; do sleep 0.025; done\nprintf async-ok\n',
    { mode: 0o700 }
  );
  const gw = createGateway({
    deviceId: 'dev-life',
    cwd,
    allowedDirectories: [cwd],
    agentBinaries: { cursor: fakeAgent },
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd] }),
  });
  const { url } = await gw.listen();
  try {
    const init = await rpc(url, null, 10, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    const sid = init.sessionId;
    const start = await rpc(url, sid, 11, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-life',
        action: 'start',
        task_id: 'task_async',
        agent_type: 'cursor',
        prompt: 'go',
        timeout_ms: 10000,
        cwd,
      },
    });
    assert.equal(start.body.result.structuredContent.status, 'running');
    assert.match(start.body.result.structuredContent.evidence.job_id, /^job_/);

    async function taskStatus(id) {
      const status = await rpc(url, sid, id, 'tools/call', {
        name: 'machine.task',
        arguments: { device_id: 'dev-life', action: 'status', task_id: 'task_async' },
      });
      return status.body.result.structuredContent;
    }
    assert.equal((await taskStatus(12)).status, 'running');
    await fs.unlink(hold);
    const deadline = performance.now() + 5000;
    let done;
    let id = 100;
    do {
      done = await taskStatus(id++);
      if (done.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (performance.now() < deadline);
    assert.equal(done.status, 'done');
    assert.equal(done.result.stdout, 'async-ok');

    await fs.writeFile(hold, '');
    const startCancel = await rpc(url, sid, 14, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-life',
        action: 'start',
        task_id: 'task_cancel',
        agent_type: 'cursor',
        prompt: 'stop me',
        timeout_ms: 10000,
        cwd,
      },
    });
    assert.equal(startCancel.body.result.structuredContent.status, 'running');
    const cancelled = await rpc(url, sid, 15, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-life',
        action: 'cancel',
        task_id: 'task_cancel',
      },
    });
    assert.equal(cancelled.body.result.structuredContent.status, 'rejected');

    const missing = await rpc(url, sid, 16, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-life',
        action: 'status',
        task_id: 'task_missing',
      },
    });
    assert.equal(missing.body.error.data.code, 'UNKNOWN_TASK');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('machine.task selects persistent native commanderd when configured', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-task-native-gw-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const binary = path.join(cwd, 'fake-commanderd');
  await fs.writeFile(
    binary,
    `#!/usr/bin/env node
import readline from 'node:readline';
if (process.argv[2] !== 'supervise-json') process.exit(2);
const jobs = new Map();
process.stdout.write(JSON.stringify({event:'ready',reconcile:{jobs_checked:0,jobs_lost:0,jobs_alive:0,tasks_checked:0,tasks_lost:0}})+'\\n');
const rl=readline.createInterface({input:process.stdin});
rl.on('line',(line)=>{const m=JSON.parse(line); let snapshot;
  if(m.action==='spawn'){snapshot={device_id:m.device_id,session_id:m.session_id,job_id:m.job_id,pid:4321,pgid:4321,state:'running',exit_code:null,signal:null,stdout:'',stderr:'',stdout_cursor:0,stderr_cursor:0};jobs.set(m.job_id,snapshot);}
  if(m.action==='snapshot'){snapshot=jobs.get(m.job_id);Object.assign(snapshot,{state:'exited',exit_code:0,stdout:'native-task-gateway',stdout_cursor:19});}
  if(m.action==='cancel'){snapshot=jobs.get(m.job_id);Object.assign(snapshot,{state:'cancelled',signal:'SIGTERM'});}
  if(m.action==='runtime'){process.stdout.write(JSON.stringify({id:m.id,ok:true,runtime:{device_id:'dev-native-task-gw',jobs:[...jobs.values()],tasks:[]}})+'\\n');return;}
  if(m.action==='shutdown'){process.stdout.write(JSON.stringify({id:m.id,ok:true})+'\\n');process.exit(0);return;}
  process.stdout.write(JSON.stringify({id:m.id,ok:true,snapshot})+'\\n');
});
`,
    { mode: 0o700 }
  );
  const gw = createGateway({
    deviceId: 'dev-native-task-gw',
    cwd,
    persistDir,
    nativeCommanderdPath: binary,
    allowedDirectories: [cwd],
    agentBinaries: { cursor: '/bin/true' },
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd] }),
  });
  const { url } = await gw.listen();
  try {
    const init = await rpc(url, null, 30, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    const run = await rpc(url, init.sessionId, 31, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-native-task-gw',
        action: 'run',
        task_id: 'task_native_gateway',
        agent_type: 'cursor',
        prompt: 'go',
        cwd,
      },
    });
    assert.equal(run.res.status, 200);
    assert.equal(run.body.result.structuredContent.status, 'done');
    assert.equal(run.body.result.structuredContent.result.stdout, 'native-task-gateway');
    assert.equal(run.body.result.structuredContent.evidence.device_id, 'dev-native-task-gw');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('machine.task keeps its full budget on an aged gateway policy', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-task-aged-'));
  const fakeAgent = path.join(cwd, 'fake-agent');
  await fs.writeFile(fakeAgent, '#!/bin/sh\nprintf aged-task-ok\n', { mode: 0o700 });
  let fakeNow = Date.now();
  const gw = createGateway({
    deviceId: 'dev-aged-task',
    cwd,
    allowedDirectories: [cwd],
    agentBinaries: { cursor: fakeAgent },
    taskPolicy: Policy.trusted({
      principal: { id: 'gateway-machine-task', kind: 'chatgpt' },
      allowedDirectories: [cwd],
      now: () => fakeNow,
      budgets: { wallTimeMs: 2_000, stepCount: 50 },
    }),
  });
  const { url } = await gw.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    assert.equal(init.res.status, 200);
    const sessionId = init.sessionId;

    fakeNow += 60_000; // gateway policy is now far past its per-request budget (#56)
    const run = await rpc(url, sessionId, 2, 'tools/call', {
      name: 'machine.task',
      arguments: {
        device_id: 'dev-aged-task',
        agent_type: 'cursor',
        prompt: 'perform bounded test task',
        cwd,
        timeout_ms: 5000,
      },
    });
    assert.equal(run.res.status, 200);
    const task = run.body.result.structuredContent;
    assert.equal(task.status, 'done');
    assert.equal(task.result.stdout, 'aged-task-ok');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
