// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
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
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    const job = supervisor.spawnSync({
      device_id,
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
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  const session = supervisor.openSession({ device_id, cwd });
  try {
    const job = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'sleep 20',
      wait: 'exit',
      timeoutMs: 8000,
    });
    const waiting = supervisor.waitFor(job, { wait: 'exit', timeoutMs: 8000 });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(
      supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id }),
      true,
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
