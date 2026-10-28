// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { AffinityError, JobSupervisor } from '../../packages/jobs/src/index.js';
import { isPidOnlyRoute, newId } from '../../packages/protocol/src/index.js';

async function withSupervisor(fn) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-pid-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    return await fn({ supervisor, session, device_id, cwd });
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

test('job_id is stable and not PID-shaped; pid is a local attribute', async () => {
  await withSupervisor(async ({ supervisor, session, device_id }) => {
    const { job, result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf hello',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.job_id, job.job_id);
    assert.equal(isPidOnlyRoute(job.job_id), false);
    assert.notEqual(String(job.job_id), String(job.pid));
    assert.equal(typeof job.pid, 'number');
    assert.ok(job.pid > 1);
  });
});

test('PID collision does not migrate a completed job onto a new process', async () => {
  await withSupervisor(async ({ supervisor, session, device_id }) => {
    const first = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf one',
      wait: 'exit',
      timeoutMs: 5000,
    });
    const oldPid = first.job.pid;
    assert.equal(supervisor.lookupPid(oldPid, { device_id }), null);
    assert.equal(
      supervisor.getJob({ device_id, session_id: session.session_id, job_id: first.job.job_id }).job_id,
      first.job.job_id,
    );

    const second = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf two',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.notEqual(second.job.job_id, first.job.job_id);
    supervisor.pidIndex.set(oldPid, second.job.job_id);
    const collided = supervisor.lookupPid(oldPid, { device_id });
    assert.equal(collided.job_id, second.job.job_id);
    assert.equal(
      supervisor.getJob({ device_id, job_id: first.job.job_id }).job_id,
      first.job.job_id,
    );
    assert.notEqual(first.job.job_id, collided.job_id);
  });
});

test('PID lookup on another device_id is refused', async () => {
  await withSupervisor(async ({ supervisor, session, device_id }) => {
    const job = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'sleep 5',
      wait: 'exit',
      timeoutMs: 5000,
    });
    try {
      const other = newId('dev');
      assert.equal(supervisor.resolveHandle({ device_id: other, pid: job.pid }), null);
      assert.throws(
        () => supervisor.lookupPid(job.pid, { device_id: other }),
        AffinityError,
      );
    } finally {
      supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id });
      await supervisor.waitFor(job, { wait: 'exit', timeoutMs: 2000 }).catch(() => {});
    }
  });
});
