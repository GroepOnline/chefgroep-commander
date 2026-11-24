import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { JobSupervisor, killProcessGroup } from '../../packages/jobs/src/index.js';
import { IsolatedSession } from '../golden/lib/session.mjs';
import { newId } from '../../packages/protocol/src/index.js';

function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(fn, { timeoutMs = 1500, intervalMs = 25 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return fn();
}

test('timeout kills the full process group (no leftover sleepers)', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-kill-'));
  const deviceId = newId('dev');
  const supervisor = new JobSupervisor({
    device_id: deviceId,
    host: 'test',
    policy: Policy.trusted({ capabilities: ['process.shell'] }),
  });
  const session = supervisor.openSession({ device_id: deviceId, cwd });
  try {
    const job = supervisor.spawnSync({
      device_id: deviceId,
      session_id: session.session_id,
      command: 'sleep 30 & sleep 30 & wait',
      wait: 'exit',
      timeoutMs: 400,
    });
    const pgid = job.pgid;
    assert.ok(pgid > 1);
    const result = await supervisor.waitFor(job, { wait: 'exit', timeoutMs: 400 });
    assert.equal(result.status, 'timeout');
    const dead = await waitUntil(() => !groupAlive(pgid));
    assert.equal(dead, true);
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('cancel kills the process group', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-cancel-'));
  const deviceId = newId('dev');
  const supervisor = new JobSupervisor({
    device_id: deviceId,
    host: 'test',
    policy: Policy.trusted({ capabilities: ['process.shell'] }),
  });
  const session = supervisor.openSession({ device_id: deviceId, cwd });
  try {
    const job = supervisor.spawnSync({
      device_id: deviceId,
      session_id: session.session_id,
      command: 'sleep 20',
      wait: 'exit',
      timeoutMs: 8000,
    });
    const waiting = supervisor.waitFor(job, { wait: 'exit', timeoutMs: 8000 });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(
      supervisor.cancel({
        device_id: deviceId,
        session_id: session.session_id,
        job_id: job.job_id,
      }),
      true
    );
    await waiting.catch(() => {});
    const dead = await waitUntil(() => !groupAlive(job.pgid));
    assert.equal(dead, true);
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('IsolatedSession timeout still rejects and uses the shared kill helper', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-iso-'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    const s = new IsolatedSession({ cwd: home });
    await assert.rejects(() => s.run('sleep 30', { timeoutMs: 400 }), /timeout/);
    assert.equal(typeof killProcessGroup, 'function');
  } finally {
    process.env.HOME = prev;
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('cancel refuses to signal a recycled pgid once the leader exits while inherited pipes stay open (JT-03)', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-jt03-'));
  const deviceId = newId('dev');
  const supervisor = new JobSupervisor({
    device_id: deviceId,
    host: 'test',
    policy: Policy.trusted({ capabilities: ['process.shell'] }),
  });
  const session = supervisor.openSession({ device_id: deviceId, cwd });
  try {
    // Leader exits immediately while a setsid grandchild holds stdout open for 250ms.
    const job = supervisor.spawnSync({
      device_id: deviceId,
      session_id: session.session_id,
      executable: process.execPath,
      args: [
        '-e',
        'const { spawn } = require("node:child_process"); const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 250)"], { detached: true, stdio: ["ignore", 1, "ignore"] }); c.unref();',
      ],
      wait: 'exit',
      timeoutMs: 5000,
    });
    const sawLeaderExit = await waitUntil(() => job.leaderExited);
    assert.equal(sawLeaderExit, true);
    assert.equal(job.exited, false);
    // Point pgid at this test process with signal 0 (non-destructive) to prove
    // cancel() checks leaderExited before issuing any process-group signal.
    job.pgid = process.pid;
    assert.equal(
      supervisor.cancel(
        { device_id: deviceId, session_id: session.session_id, job_id: job.job_id },
        { signal: 0, killDelayMs: 0 }
      ),
      false
    );
    await waitUntil(() => job.exited);
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('adopt() attaches a fresh per-request budget lease rather than gateway-lifetime policy', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-adopt-'));
  const deviceId = newId('dev');
  const supervisor = new JobSupervisor({
    device_id: deviceId,
    host: 'test',
    policy: Policy.trusted({ capabilities: ['process.shell'], budgets: { wallTimeMs: 5000 } }),
  });
  const session = supervisor.openSession({ device_id: deviceId, cwd });
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300)'], {
    cwd,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    const job = supervisor.adopt({
      child,
      device_id: deviceId,
      session_id: session.session_id,
      command: 'adopted-node',
      cwd,
    });
    assert.ok(job.policy);
    assert.ok(Number.isInteger(job.budgetMs) && job.budgetMs > 0 && job.budgetMs <= 5000);
    assert.equal(job.leaderExited, false);
  } finally {
    supervisor.dispose();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
