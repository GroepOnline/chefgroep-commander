// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { JobSupervisor, evaluateWait } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

async function withSupervisor(fn) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-wait-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    return await fn({ supervisor, session, device_id });
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

test('evaluateWait covers exit, regex, idle, timeout', () => {
  const started = 0;
  assert.equal(evaluateWait({ wait: 'exit', started, now: 10, exited: true }).reason, 'exit');
  assert.equal(evaluateWait({ wait: 'exit', started, now: 50, timeoutMs: 40, exited: false }).kill, true);
  assert.equal(
    evaluateWait({ wait: 'regex', regex: 'READY', output: 'x READY', started, now: 10 }).reason,
    'regex',
  );
  assert.equal(
    evaluateWait({ wait: 'idle', started, lastOutputAt: 0, idleMs: 20, now: 25, exited: false }).reason,
    'idle',
  );
  assert.equal(
    evaluateWait({ wait: 'idle', started, lastOutputAt: null, idleMs: 20, now: 25, exited: false }).done,
    false,
  );
  assert.equal(
    evaluateWait({
      wait: 'idle',
      started,
      lastOutputAt: null,
      idleMs: 20,
      timeoutMs: 40,
      now: 50,
      exited: false,
    }).reason,
    'timeout',
  );
  assert.equal(
    evaluateWait({ wait: 'timeout', started, now: 50, timeoutMs: 40, exited: false }).reason,
    'timeout',
  );
  assert.equal(
    evaluateWait({ wait: 'timeout', started, now: 50, timeoutMs: 40, exited: false }).kill,
    false,
  );
});

test('wait=exit returns stdout and exit_code 0', async () => {
  await withSupervisor(async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf hello',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    assert.equal(result.exit_code, 0);
    assert.equal(result.stdout, 'hello');
  });
});

test('wait=regex returns when output matches; job stays running', async () => {
  await withSupervisor(async ({ supervisor, session, device_id }) => {
    const job = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'printf READY; sleep 8',
      wait: 'regex',
      regex: 'READY',
      timeoutMs: 5000,
    });
    const result = await supervisor.waitFor(job, { wait: 'regex', regex: 'READY', timeoutMs: 5000 });
    assert.match(result.stdout, /READY/);
    assert.equal(result.status, 'running');
    assert.equal(job.exited, false);
    supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id });
  });
});

test('wait=idle returns after silence without killing the group', async () => {
  await withSupervisor(async ({ supervisor, session, device_id }) => {
    const job = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'printf READY; sleep 8',
      wait: 'idle',
      idleMs: 150,
      timeoutMs: 5000,
    });
    const result = await supervisor.waitFor(job, { wait: 'idle', idleMs: 150, timeoutMs: 5000 });
    assert.match(result.stdout, /READY/);
    assert.equal(result.status, 'running');
    assert.equal(job.exited, false);
    supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id });
  });
});

test('wait=timeout returns while the job keeps running', async () => {
  await withSupervisor(async ({ supervisor, session, device_id }) => {
    const job = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'sleep 8',
      wait: 'timeout',
      timeoutMs: 200,
    });
    const result = await supervisor.waitFor(job, { wait: 'timeout', timeoutMs: 200 });
    assert.equal(result.status, 'running');
    assert.equal(job.exited, false);
    supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id });
  });
});
