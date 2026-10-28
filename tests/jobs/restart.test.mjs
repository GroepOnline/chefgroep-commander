// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import syncFs from 'node:fs';
import fs from 'node:fs/promises';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import {
  AffinityError,
  JobSupervisor,
  JobsPathError,
  SessionStore,
} from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

test('in-memory jobs die on restart; durable session identity stays on the device', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-persist-'));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-cwd-'));
  const device_id = newId('dev');
  const first = new JobSupervisor({ device_id, host: 'test', persistDir, policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  try {
    const session = first.openSession({
      device_id,
      cwd,
      envOverlay: { MARKER: 'stay' },
    });
    const job = first.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'sleep 8',
      wait: 'exit',
      timeoutMs: 5000,
    });
    const childClosed = job.exited
      ? Promise.resolve()
      : new Promise((resolve) => job.child.once('close', () => resolve()));
    assert.ok(first.getJob({ device_id, job_id: job.job_id }));
    first.forgetLiveJobs({ kill: true });
    await childClosed;
    assert.equal(first.listJobs().length, 0);
    assert.equal(first.getJob({ device_id, job_id: job.job_id }), null);

    const reloaded = new SessionStore({ device_id, persistDir });
    const restored = reloaded.get({ device_id, session_id: session.session_id });
    assert.equal(path.resolve(restored.cwd), path.resolve(cwd));
    assert.equal(restored.env_overlay.MARKER, 'stay');
    assert.deepEqual(reloaded.protocolView(session.session_id).env_keys, ['MARKER']);
    assert.equal(reloaded.protocolView(session.session_id).env_overlay, undefined);

    const other = newId('dev');
    assert.throws(() => new SessionStore({ device_id: other, persistDir }), AffinityError);

    const second = new JobSupervisor({ device_id, host: 'test', persistDir });
    assert.equal(second.listJobs().length, 0);
    second.dispose();
  } finally {
    first.dispose();
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('job state refuses live Desktop Commander home dirs', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-home-'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    await fs.mkdir(path.join(home, '.claude-server-commander'));
    await fs.mkdir(path.join(home, '.desktop-commander-device'));
    assert.throws(
      () => new SessionStore({ device_id: newId('dev'), persistDir: path.join(home, '.claude-server-commander') }),
      JobsPathError,
    );
    assert.throws(
      () => new SessionStore({ device_id: newId('dev'), persistDir: path.join(home, '.desktop-commander-device') }),
      JobsPathError,
    );

    const alias = path.join(home, 'safe-looking-job-state');
    const nestedTarget = path.join(home, '.claude-server-commander', 'nested');
    await fs.symlink(path.join(home, '.claude-server-commander'), alias);
    assert.throws(
      () => new SessionStore({ device_id: newId('dev'), persistDir: path.join(alias, 'nested') }),
      JobsPathError,
    );
    await assert.rejects(
      () => fs.access(nestedTarget),
      (error) => error?.code === 'ENOENT',
    );
  } finally {
    process.env.HOME = prev;
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('job state writes through the canonical path after validation', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-race-home-'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  const safeTarget = path.join(home, 'safe-target');
  const bannedTarget = path.join(home, '.claude-server-commander');
  const alias = path.join(home, 'safe-looking-state');
  const safeNested = path.join(safeTarget, 'nested');
  const bannedNested = path.join(bannedTarget, 'nested');
  await fs.mkdir(safeTarget);
  await fs.mkdir(bannedTarget);
  await fs.symlink(safeTarget, alias);

  const originalMkdirSync = syncFs.mkdirSync;
  let swapped = false;
  syncFs.mkdirSync = function mkdirSyncWithAliasSwap(candidate, options) {
    if (!swapped) {
      swapped = true;
      syncFs.unlinkSync(alias);
      syncFs.symlinkSync(bannedTarget, alias);
    }
    return originalMkdirSync.call(this, candidate, options);
  };

  try {
    const store = new SessionStore({
      device_id: newId('dev'),
      persistDir: path.join(alias, 'nested'),
    });
    assert.equal(store.persistDir, safeNested);
    assert.equal((await fs.stat(safeNested)).isDirectory(), true);
    await assert.rejects(
      () => fs.access(bannedNested),
      (error) => error?.code === 'ENOENT',
    );
  } finally {
    syncFs.mkdirSync = originalMkdirSync;
    process.env.HOME = prev;
    await fs.rm(home, { recursive: true, force: true });
  }
});
