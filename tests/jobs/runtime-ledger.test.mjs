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
  const supervisor = new JobSupervisor({
    device_id,
    host: 'test',
    persistDir,
    policy: Policy.trusted({ capabilities: ['process.shell'] }),
  });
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
  const supervisor = new JobSupervisor({
    device_id,
    host: 'test',
    persistDir,
    policy: Policy.trusted({ capabilities: ['process.shell'] }),
  });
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
      supervisor.cancel(
        { device_id, session_id: session.session_id, job_id: job.job_id },
        {
          signal: 0,
          killDelayMs: 0,
        }
      ),
      false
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
      /runtime state belongs to dev_one, not dev_two/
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
    /structurally invalid/
  );
  assert.equal(await fs.readFile(ledgerPath, 'utf8'), invalid);
  assert.throws(
    () => new JobSupervisor({ device_id: 'dev-invalid', host: 'test', persistDir }),
    /structurally invalid/
  );
  assert.equal(await fs.readFile(ledgerPath, 'utf8'), invalid);
});

test('ordinary ledger writers preserve cleanup quarantine added after adapter startup', async (t) => {
  const writers = {
    session: (ledger) =>
      ledger.recordSession({ session_id: 'ses_updated', cwd: '/tmp', status: 'open' }),
    task: (ledger) =>
      ledger.recordTask({ task_id: 'task_updated', session_id: 'ses_updated', status: 'done' }),
    job: (ledger) =>
      ledger.recordJob({
        job_id: 'job_pending',
        session_id: 'ses_pending',
        state: 'exited',
        cleanup_pending: false,
      }),
  };
  for (const [name, mutate] of Object.entries(writers)) {
    await t.test(name, async () => {
      const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-quarantine-'));
      try {
        const ledger = new RuntimeLedgerAdapter({ device_id: 'dev_pending', persistDir });
        ledger.recordJob({
          job_id: 'job_pending',
          session_id: 'ses_pending',
          state: 'running',
          runtime_owner: 'commanderd',
        });
        const file = path.join(persistDir, 'runtime.json');
        const native = JSON.parse(await fs.readFile(file, 'utf8'));
        native.jobs[0].state = 'lost';
        native.jobs[0].cleanup_pending = true;
        native.jobs[0].reason = 'native_owner_restart_cleanup_unverified';
        native.jobs.push({ ...native.jobs[0], job_id: 'job_added_by_native' });
        native.sessions.push({
          session_id: 'ses_native',
          cwd: '/tmp',
          state: 'open',
          updated_at_ms: 1,
        });
        native.tasks.push({
          task_id: 'task_native',
          session_id: 'ses_native',
          job_id: 'job_added_by_native',
          state: 'lost',
          reason: 'native_linked_job_lost_after_restart',
          updated_at_ms: 1,
        });
        await fs.writeFile(file, JSON.stringify(native));

        // The caller intentionally does not reload before this ordinary write.
        mutate(ledger);
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        assert.equal(saved.jobs.find((job) => job.job_id === 'job_pending')?.cleanup_pending, true);
        assert.deepEqual(
          saved.jobs.find((job) => job.job_id === 'job_added_by_native'),
          native.jobs[1]
        );
        assert.deepEqual(
          saved.sessions.find((session) => session.session_id === 'ses_native'),
          native.sessions[0]
        );
        assert.deepEqual(
          saved.tasks.find((task) => task.task_id === 'task_native'),
          native.tasks[0]
        );
      } finally {
        await fs.rm(persistDir, { recursive: true, force: true });
      }
    });
  }
});

test('cleanup_pending is an optional boolean compatible with legacy records', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-marker-schema-'));
  try {
    const ledger = new RuntimeLedgerAdapter({ device_id: 'dev_marker', persistDir });
    ledger.recordJob({ job_id: 'job_marker', session_id: 'ses_marker', state: 'lost' });
    const file = path.join(persistDir, 'runtime.json');
    const value = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(Object.hasOwn(value.jobs[0], 'cleanup_pending'), false);
    assert.doesNotThrow(() => new RuntimeLedgerAdapter({ device_id: 'dev_marker', persistDir }));
    for (const marker of [false, true]) {
      value.jobs[0].cleanup_pending = marker;
      await fs.writeFile(file, JSON.stringify(value));
      assert.equal(
        new RuntimeLedgerAdapter({ device_id: 'dev_marker', persistDir }).state.jobs[0]
          .cleanup_pending,
        marker
      );
    }
    for (const marker of [null, 0, 'false', [], {}]) {
      value.jobs[0].cleanup_pending = marker;
      await fs.writeFile(file, JSON.stringify(value));
      assert.throws(
        () => new RuntimeLedgerAdapter({ device_id: 'dev_marker', persistDir }),
        /structurally invalid/
      );
    }
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('a stale ledger writer cannot overwrite newly corrupt persistence', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-stale-invalid-'));
  try {
    const ledger = new RuntimeLedgerAdapter({ device_id: 'dev_stale', persistDir });
    ledger.recordSession({ session_id: 'ses_before', cwd: '/tmp', status: 'open' });
    const file = path.join(persistDir, 'runtime.json');
    const invalid = '{incomplete native ledger';
    await fs.writeFile(file, invalid);
    assert.throws(
      () => ledger.recordSession({ session_id: 'ses_after', cwd: '/tmp', status: 'open' }),
      /runtime ledger is corrupt/
    );
    assert.equal(await fs.readFile(file, 'utf8'), invalid);
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('recordTask fails closed without session_id instead of writing schema-invalid null', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-task-session-'));
  try {
    const ledger = new RuntimeLedgerAdapter({ device_id: 'dev_task', persistDir });
    assert.throws(
      () => ledger.recordTask({ task_id: 'task_missing_session', status: 'running' }),
      /session_id/
    );
    assert.doesNotThrow(() => new RuntimeLedgerAdapter({ device_id: 'dev_task', persistDir }));
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});
