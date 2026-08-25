import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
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
  await fs.writeFile(fakeAgent, '#!/bin/sh\nsleep 0.2\nprintf async-ok\n', { mode: 0o700 });
  const gw = createGateway({ deviceId: 'dev-life', cwd, allowedDirectories: [cwd], agentBinaries: { cursor: fakeAgent } });
  const { url } = await gw.listen();
  try {
    const init = await rpc(url, null, 10, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const sid = init.sessionId;
    const start = await rpc(url, sid, 11, 'tools/call', { name: 'machine.task', arguments: {
      device_id: 'dev-life', action: 'start', task_id: 'task_async', agent_type: 'cursor', prompt: 'go', cwd,
    } });
    assert.equal(start.body.result.structuredContent.status, 'running');
    assert.match(start.body.result.structuredContent.evidence.job_id, /^job_/);

    const running = await rpc(url, sid, 12, 'tools/call', { name: 'machine.task', arguments: {
      device_id: 'dev-life', action: 'status', task_id: 'task_async',
    } });
    assert.equal(running.body.result.structuredContent.status, 'running');
    await new Promise((resolve) => setTimeout(resolve, 350));
    const done = await rpc(url, sid, 13, 'tools/call', { name: 'machine.task', arguments: {
      device_id: 'dev-life', action: 'status', task_id: 'task_async',
    } });
    assert.equal(done.body.result.structuredContent.status, 'done');
    assert.equal(done.body.result.structuredContent.result.stdout, 'async-ok');

    await fs.writeFile(fakeAgent, '#!/bin/sh\nsleep 5\n', { mode: 0o700 });
    const startCancel = await rpc(url, sid, 14, 'tools/call', { name: 'machine.task', arguments: {
      device_id: 'dev-life', action: 'start', task_id: 'task_cancel', agent_type: 'cursor', prompt: 'stop me', cwd,
    } });
    assert.equal(startCancel.body.result.structuredContent.status, 'running');
    const cancelled = await rpc(url, sid, 15, 'tools/call', { name: 'machine.task', arguments: {
      device_id: 'dev-life', action: 'cancel', task_id: 'task_cancel',
    } });
    assert.equal(cancelled.body.result.structuredContent.status, 'rejected');

    const missing = await rpc(url, sid, 16, 'tools/call', { name: 'machine.task', arguments: {
      device_id: 'dev-life', action: 'status', task_id: 'task_missing',
    } });
    assert.equal(missing.body.error.data.code, 'UNKNOWN_TASK');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
