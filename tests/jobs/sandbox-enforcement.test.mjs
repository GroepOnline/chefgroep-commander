import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { Policy, PolicyDeniedError } from '../../packages/policy/src/index.js';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

// d60f89aa: suites that exercise mechanics with the default acknowledgment are
// separate; this file asserts the fail-closed default and its escape hatches.
delete process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX;

async function withWorkdir(run) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-sandbox-'));
  try {
    return await run(cwd);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

function openSupervisor(opts = {}) {
  return new JobSupervisor({
    device_id: newId('dev'),
    host: 'test',
    ...opts,
  });
}

test('sandboxed spawn is rejected by default: egress:none is not enforceable on the fallback', async () => {
  await withWorkdir(async (cwd) => {
    const supervisor = openSupervisor({
      policy: Policy.sandboxed({ capabilities: ['process.shell'] }),
    });
    const session = supervisor.openSession({ cwd });
    assert.throws(
      () =>
        supervisor.spawnSync({
          device_id: supervisor.device_id,
          session_id: session.session_id,
          command: 'echo hi',
        }),
      (err) => err instanceof PolicyDeniedError && /network\.egress:none/.test(err.message)
    );
    assert.equal(supervisor.jobs.size, 0);
    supervisor.dispose();
  });
});

test('COMMANDER_ALLOW_UNCONFINED_SANDBOX=1 acknowledges unconfined sandbox execution', async () => {
  await withWorkdir(async (cwd) => {
    process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
    let supervisor;
    try {
      supervisor = openSupervisor({
        policy: Policy.sandboxed({ capabilities: ['process.shell'] }),
      });
      const session = supervisor.openSession({ cwd });
      const job = supervisor.spawnSync({
        device_id: supervisor.device_id,
        session_id: session.session_id,
        command: 'echo acknowledged',
      });
      assert.equal(job.confinement, 'acknowledged-unconfined');
      await supervisor.waitFor(job, { wait: 'exit', timeoutMs: 4000 });
    } finally {
      delete process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX;
      supervisor?.dispose();
    }
  });
});

test('declared filesystem scope is enforced at spawn even with acknowledgment', async () => {
  await withWorkdir(async (cwd) => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-outside-'));
    try {
      const supervisor = openSupervisor({
        policy: Policy.sandboxed({ allowedDirectories: [cwd], capabilities: ['process.shell'] }),
        sandboxEnforcement: 'acknowledge',
      });
      const session = supervisor.openSession({ cwd: outside });
      assert.throws(
        () =>
          supervisor.spawnSync({
            device_id: supervisor.device_id,
            session_id: session.session_id,
            command: 'echo hi',
          }),
        (err) =>
          err instanceof PolicyDeniedError && /outside the granted filesystem scope/.test(err.message)
      );
      assert.equal(supervisor.jobs.size, 0);
      supervisor.dispose();
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

test('in-scope workdir with acknowledgment runs and records its confinement', async () => {
  await withWorkdir(async (cwd) => {
    const supervisor = openSupervisor({
      policy: Policy.sandboxed({ allowedDirectories: [cwd], capabilities: ['process.shell'] }),
      sandboxEnforcement: 'acknowledge',
    });
    const session = supervisor.openSession({ cwd });
    const job = supervisor.spawnSync({
      device_id: supervisor.device_id,
      session_id: session.session_id,
      command: 'echo scoped',
    });
    assert.equal(job.confinement, 'acknowledged-unconfined');
    const result = await supervisor.waitFor(job, { wait: 'exit', timeoutMs: 4000 });
    assert.equal(result.status, 'exited');
    supervisor.dispose();
  });
});

test('trusted-class policies are not gated on egress:none', async () => {
  await withWorkdir(async (cwd) => {
    const supervisor = openSupervisor({ policy: Policy.trusted({}) });
    const session = supervisor.openSession({ cwd });
    const job = supervisor.spawnSync({
      device_id: supervisor.device_id,
      session_id: session.session_id,
      executable: process.execPath,
      args: ['-e', 'process.stdout.write("trusted")'],
    });
    assert.equal(job.confinement, 'unconfined-trusted');
    await supervisor.waitFor(job, { wait: 'exit', timeoutMs: 4000 });
    supervisor.dispose();
  });
});
