import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { JobSupervisor } from '../../packages/jobs/src/supervisor.js';
import { Policy } from '../../packages/policy/src/index.js';
import { NativeTaskRunner } from '../../packages/tasks/src/native-runner.js';

class FakeNativeClient {
  constructor(deviceId) {
    this.deviceId = deviceId;
    this.jobs = new Map();
    this.tasks = new Map();
    this.pid = 4000;
  }
  async spawn(prepared) {
    const snapshot = {
      device_id: prepared.device_id,
      session_id: prepared.session_id,
      job_id: prepared.job_id,
      pid: ++this.pid,
      pgid: this.pid,
      state: 'running',
      exit_code: null,
      signal: null,
      stdout: '',
      stderr: '',
      stdout_cursor: 0,
      stderr_cursor: 0,
    };
    this.jobs.set(prepared.job_id, snapshot);
    return snapshot;
  }
  async snapshot(jobId) {
    return this.jobs.get(jobId);
  }
  async cancel(jobId) {
    const s = this.jobs.get(jobId);
    Object.assign(s, { state: 'cancelled', signal: 'SIGTERM' });
    return s;
  }
  async closeStdin(jobId) {
    if (this.closeStdinError) throw this.closeStdinError;
    const snapshot = this.jobs.get(jobId);
    snapshot.stdin_closed = true;
    if (this.requireEof) this.finish(jobId, 'native-eof');
    return snapshot;
  }
  async recordTask(task) {
    this.tasks.set(task.task_id, { ...task });
  }
  async runtime() {
    return {
      device_id: this.deviceId,
      jobs: [...this.jobs.values()],
      tasks: [...this.tasks.values()],
    };
  }
  async close() {}
  finish(jobId, stdout = 'ok') {
    const s = this.jobs.get(jobId);
    Object.assign(s, { state: 'exited', exit_code: 0, stdout, stdout_cursor: stdout.length });
  }
}

async function fixture() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-task-'));
  const agent = path.join(cwd, 'agent');
  await fs.writeFile(agent, '#!/bin/sh\n', { mode: 0o700 });
  const policy = Policy.trusted({
    principal: { id: 'native-task-test', kind: 'mcp' },
    allowedDirectories: [cwd],
  });
  const supervisor = new JobSupervisor({ device_id: 'dev-native-task', host: 'test-host', policy });
  const client = new FakeNativeClient('dev-native-task');
  const runner = new NativeTaskRunner({ supervisor, binaries: { cursor: agent }, client });
  return { cwd, supervisor, client, runner };
}

test('native task start/status completes through persistent client contract', async () => {
  const { cwd, supervisor, client, runner } = await fixture();
  try {
    const started = await runner.start({
      task_id: 'task_native_done',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2000,
    });
    assert.equal(started.status, 'running');
    client.finish(started.evidence.job_id, 'native-ok');
    await new Promise((r) => setTimeout(r, 80));
    const done = await runner.status('task_native_done');
    assert.equal(done.status, 'done');
    assert.equal(done.result.stdout, 'native-ok');
    assert.equal(client.tasks.get('task_native_done').state, 'exited');
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native task closes noninteractive agent stdin so an EOF-gated agent can finish', async () => {
  const { cwd, supervisor, client, runner } = await fixture();
  client.requireEof = true;
  try {
    const done = await runner.run({
      task_id: 'task_native_eof',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2000,
    });
    assert.equal(done.status, 'done');
    assert.equal(done.result.stdout, 'native-eof');
    assert.equal(client.jobs.get(done.evidence.job_id).stdin_closed, true);
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native task cancels a spawned job when stdin closure fails', async () => {
  const { cwd, supervisor, client, runner } = await fixture();
  client.closeStdinError = new Error('stdin close failed');
  try {
    const failed = await runner.start({
      task_id: 'task_native_close_failure',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2000,
    });
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /stdin close failed/);
    assert.equal(client.jobs.get(failed.evidence.job_id).state, 'cancelled');
    assert.equal(client.tasks.get(failed.task_id).state, 'failed');
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native task shares one policy lease across authorization and budget accounting', async () => {
  const { cwd, supervisor, client, runner } = await fixture();
  const leasePolicy = supervisor.leasePolicy.bind(supervisor);
  let leaseCalls = 0;
  supervisor.leasePolicy = () => {
    leaseCalls += 1;
    return leasePolicy();
  };
  try {
    const started = await runner.start({
      task_id: 'task_native_single_lease',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2000,
    });
    assert.equal(started.status, 'running');
    assert.equal(leaseCalls, 1);
    await runner.cancel(started.task_id);
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native task cancel preserves rejected semantics', async () => {
  const { cwd, supervisor, client, runner } = await fixture();
  try {
    const started = await runner.start({
      task_id: 'task_native_cancel',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2000,
    });
    const cancelled = await runner.cancel(started.task_id);
    assert.equal(cancelled.status, 'rejected');
    assert.equal(client.tasks.get(started.task_id).state, 'cancelled');
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native task poll failure records failed instead of leaving running', async () => {
  const { cwd, supervisor, client, runner } = await fixture();
  try {
    client.snapshot = async () => {
      throw new Error('snapshot poll failed');
    };
    const started = await runner.start({
      task_id: 'task_native_poll',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2000,
    });
    assert.equal(started.status, 'running');
    await runner.tasks.get(started.task_id).waiter;
    const failed = await runner.status('task_native_poll');
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /snapshot poll failed/);
    assert.equal(client.tasks.get('task_native_poll').state, 'failed');
    const restarted = new NativeTaskRunner({
      supervisor,
      binaries: { cursor: path.join(cwd, 'agent') },
      client,
    });
    const recovered = await restarted.status('task_native_poll');
    assert.equal(recovered.status, 'failed');
    assert.match(recovered.error, /snapshot poll failed/);
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('native task budget is request-scoped and survives gateway uptime', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-aged-'));
  const agent = path.join(cwd, 'agent');
  await fs.writeFile(agent, '#!/bin/sh\n', { mode: 0o700 });
  let fakeNow = Date.now();
  const policy = Policy.trusted({
    principal: { id: 'native-aged-task', kind: 'mcp' },
    allowedDirectories: [cwd],
    now: () => fakeNow,
    budgets: { wallTimeMs: 1_000, stepCount: 50 },
  });
  const supervisor = new JobSupervisor({ device_id: 'dev-native-aged', host: 'test-host', policy });
  const client = new FakeNativeClient('dev-native-aged');
  const runner = new NativeTaskRunner({ supervisor, binaries: { cursor: agent }, client });
  try {
    fakeNow += 60_000; // gateway alive far beyond the per-task budget (#56)
    const started = await runner.start({
      task_id: 'task_native_aged',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2000,
    });
    assert.equal(started.status, 'running');
    client.finish(started.evidence.job_id, 'aged-ok');
    await new Promise((r) => setTimeout(r, 80));
    const done = await runner.status('task_native_aged');
    assert.equal(done.status, 'done');
    assert.equal(done.result.stdout, 'aged-ok');
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

class FakeEventNativeClient extends FakeNativeClient {
  constructor(deviceId) {
    super(deviceId);
    this.snapshotCalls = 0;
    this.exitWaiters = new Map();
    this.terminalEvents = new Map();
  }
  supportsExitEvents() {
    return true;
  }
  async snapshot(jobId) {
    this.snapshotCalls += 1;
    return super.snapshot(jobId);
  }
  clearTerminalEvent(jobId) {
    this.terminalEvents.delete(jobId);
  }
  waitForExit(jobId, { timeoutMs = null, signal = null } = {}) {
    const buffered = this.terminalEvents.get(jobId);
    if (buffered) {
      this.terminalEvents.delete(jobId);
      return Promise.resolve(buffered);
    }
    return new Promise((resolve, reject) => {
      let timer = null;
      const cleanup = () => {
        if (timer != null) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        this.exitWaiters.delete(jobId);
      };
      const onAbort = () => {
        cleanup();
        const err = new Error('aborted');
        err.code = 'JOB_WAIT_ABORTED';
        reject(err);
      };
      this.exitWaiters.set(jobId, {
        resolve: (snap) => {
          cleanup();
          resolve(snap);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      if (timeoutMs != null) {
        timer = setTimeout(() => {
          cleanup();
          const err = new Error(`timed out after ${timeoutMs}ms`);
          err.code = 'JOB_WAIT_TIMEOUT';
          reject(err);
        }, timeoutMs);
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  finish(jobId, stdout = 'ok') {
    super.finish(jobId, stdout);
    const snap = this.jobs.get(jobId);
    const waiter = this.exitWaiters.get(jobId);
    if (waiter) waiter.resolve(snap);
    else this.terminalEvents.set(jobId, snap);
  }
  crash(message = 'commanderd supervisor exited (SIGKILL)') {
    for (const waiter of this.exitWaiters.values()) {
      waiter.reject(new Error(message));
    }
    this.exitWaiters.clear();
  }
}

test('native task runner awaits job_exit with zero snapshot polls and cleans up on cancel/timeout/crash', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-task-events-'));
  const agent = path.join(cwd, 'agent');
  await fs.writeFile(agent, '#!/bin/sh\n', { mode: 0o700 });
  const policy = Policy.trusted({
    principal: { id: 'native-task-events', kind: 'mcp' },
    allowedDirectories: [cwd],
  });
  const supervisor = new JobSupervisor({ device_id: 'dev-native-events', host: 'test-host', policy });
  const client = new FakeEventNativeClient('dev-native-events');
  const runner = new NativeTaskRunner({ supervisor, binaries: { cursor: agent }, client });
  try {
    // Normal completion with zero snapshot polls.
    const started = await runner.start({
      task_id: 'task_evt_ok',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2_000,
    });
    assert.equal(started.status, 'running');
    assert.equal(client.exitWaiters.size, 1);
    client.finish(started.evidence.job_id, 'event-stdout');
    await runner.tasks.get('task_evt_ok').waiter;
    const done = await runner.status('task_evt_ok');
    assert.equal(done.status, 'done');
    assert.equal(done.result.stdout, 'event-stdout');
    assert.equal(client.exitWaiters.size, 0);

    // Explicit cancel cleans up waiter.
    const toCancel = await runner.start({
      task_id: 'task_evt_cancel',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2_000,
    });
    assert.equal(client.exitWaiters.size, 1);
    const cancelled = await runner.cancel(toCancel.task_id);
    assert.equal(cancelled.status, 'rejected');
    await runner.tasks.get('task_evt_cancel').waiter;
    assert.equal(client.exitWaiters.size, 0);

    // Timeout cancels and cleans up waiter.
    const timedOut = await runner.run({
      task_id: 'task_evt_timeout',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 40,
    });
    assert.equal(timedOut.status, 'failed');
    assert.equal(timedOut.error, 'timeout');
    assert.equal(client.exitWaiters.size, 0);

    // Unexpected supervisor crash settles waiter and marks task failed.
    const toCrash = await runner.start({
      task_id: 'task_evt_crash',
      agent_type: 'cursor',
      prompt: 'go',
      cwd,
      timeout_ms: 2_000,
    });
    assert.equal(client.exitWaiters.size, 1);
    client.crash();
    await runner.tasks.get(toCrash.task_id).waiter;
    const crashed = await runner.status(toCrash.task_id);
    assert.equal(crashed.status, 'failed');
    assert.match(crashed.error, /commanderd supervisor exited/);
    assert.equal(client.exitWaiters.size, 0);

    assert.equal(
      client.snapshotCalls,
      0,
      'NativeTaskRunner must not call snapshot() when exit events are supported',
    );
  } finally {
    await runner.dispose();
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
