// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { IsolatedSession } from './lib/session.mjs';

async function withHome(fn) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-golden-'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    return await fn(home);
  } finally {
    process.env.HOME = prev;
    await fs.rm(home, { recursive: true, force: true });
  }
}

test('one-shot exec returns exit 0 and stdout', async () => {
  await withHome(async (home) => {
    const s = new IsolatedSession({ cwd: home });
    const r = await s.run('printf hello');
    assert.equal(r.status, 'exited');
    assert.equal(r.exit_code, 0);
    assert.equal(r.stdout, 'hello');
    assert.equal(typeof r.job_id, 'string');
    assert.equal(typeof r.pid, 'number');
    assert.equal(typeof r.device_id, 'string');
    assert.equal(typeof r.session_id, 'string');
    assert.equal(r.snapshot_id, null);
    assert.equal(r.audit_id, null);
  });
});

test('timeout kills the process group', async () => {
  await withHome(async (home) => {
    const s = new IsolatedSession({ cwd: home });
    await assert.rejects(() => s.run('sleep 30', { timeoutMs: 400 }), /timeout/);
  });
});

test('background-style run still has a pid and can be cancelled', async () => {
  await withHome(async (home) => {
    const s = new IsolatedSession({ cwd: home });
    const p = s.run('sleep 20', { timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 80));
    const [job] = [...s.jobs.values()];
    assert.ok(job.pid > 1);
    assert.equal(s.cancel(job.jobId), true);
    await p.catch(() => {});
  });
});

test('incremental stdout is captured before exit', async () => {
  await withHome(async (home) => {
    const s = new IsolatedSession({ cwd: home });
    const r = await s.run('printf a; printf b; printf c');
    assert.equal(r.stdout, 'abc');
  });
});
