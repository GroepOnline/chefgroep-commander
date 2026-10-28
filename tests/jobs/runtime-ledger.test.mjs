// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { JobSupervisor, RuntimeLedgerAdapter } from '../../packages/jobs/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

test('job supervisor persists native-compatible session/job runtime state', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-ledger-'));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-cwd-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', persistDir, policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  try {
    const session = supervisor.openSession({ device_id, cwd });
    const { job, result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf native-ledger',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    const raw = JSON.parse(await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'));
    assert.equal(raw.schema_version, 1);
    assert.equal(raw.device_id, device_id);
    assert.equal(raw.sessions[0].session_id, session.session_id);
    assert.equal(raw.jobs.find((entry) => entry.job_id === job.job_id).state, 'exited');
  } finally {
    supervisor.dispose();
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('cancelling a completed job preserves its terminal ledger record without probing a reused pgid', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-cancelled-'));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-cancelled-cwd-'));
  const device_id = newId('dev');
  const supervisor = new JobSupervisor({ device_id, host: 'test', persistDir, policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
  try {
    const session = supervisor.openSession({ device_id, cwd });
    const { job, result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'true',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    assert.equal(job.exited, true);

    // SIG 0 is non-mutating. Pointing the stale record at this test process
    // makes a pre-fix implementation observably attempt a signal without
    // risking a real process termination.
    job.pgid = process.pid;
    assert.equal(
      supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id }, {
        signal: 0,
        killDelayMs: 0,
      }),
      false,
    );

    const raw = JSON.parse(await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'));
    assert.equal(raw.jobs.find((entry) => entry.job_id === job.job_id)?.state, 'exited');
  } finally {
    supervisor.dispose();
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('runtime ledger refuses state from another device', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-affinity-'));
  try {
    const first = new RuntimeLedgerAdapter({ device_id: 'dev_one', persistDir });
    first.recordTask({ task_id: 'task_one', status: 'running', session_id: 'ses_one' });
    assert.throws(
      () => new RuntimeLedgerAdapter({ device_id: 'dev_two', persistDir }),
      /runtime state belongs to dev_one, not dev_two/,
    );
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('runtime ledger rejects structurally invalid persistence without rewriting it', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-invalid-'));
  const ledgerPath = path.join(persistDir, 'runtime.json');
  const invalid = JSON.stringify({
    schema_version: 1,
    device_id: 'dev-invalid',
    sessions: [],
    jobs: 'not-an-array',
    tasks: [],
  });
  await fs.writeFile(ledgerPath, invalid);
  assert.throws(
    () => new RuntimeLedgerAdapter({ device_id: 'dev-invalid', persistDir }),
    /structurally invalid/,
  );
  assert.equal(await fs.readFile(ledgerPath, 'utf8'), invalid);
  assert.throws(
    () => new JobSupervisor({ device_id: 'dev-invalid', host: 'test', persistDir }),
    /structurally invalid/,
  );
  assert.equal(await fs.readFile(ledgerPath, 'utf8'), invalid);
});
