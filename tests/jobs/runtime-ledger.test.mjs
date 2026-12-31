import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { JobSupervisor, RuntimeLedgerAdapter } from '../../packages/jobs/src/index.js';
import { parseRuntimeLedger } from '../../packages/jobs/src/runtime-ledger-schema.js';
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
    await supervisor.runtimeLedger.flush();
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

    await supervisor.runtimeLedger.flush();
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
    await first.flush();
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
        await ledger.flush();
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
        await ledger.flush();
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        assert.equal(saved.jobs.find((job) => job.job_id === 'job_pending')?.cleanup_pending, true);
        assert.equal(
          saved.jobs.find((job) => job.job_id === 'job_pending')?.reason,
          'native_owner_restart_cleanup_unverified'
        );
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
    await ledger.flush();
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
  const ledger = new RuntimeLedgerAdapter({ device_id: 'dev_stale', persistDir });
  try {
    ledger.recordSession({ session_id: 'ses_before', cwd: '/tmp', status: 'open' });
    await ledger.flush();
    const file = path.join(persistDir, 'runtime.json');
    const invalid = '{incomplete native ledger';
    await fs.writeFile(file, invalid);
    ledger.recordSession({ session_id: 'ses_after', cwd: '/tmp', status: 'open' });
    await assert.rejects(() => ledger.flush(), /runtime ledger is corrupt/);
    assert.equal(await fs.readFile(file, 'utf8'), invalid);
  } finally {
    try {
      ledger.dispose();
    } catch {
      // Expected: runtime.json is intentionally corrupt in this test; dispose still cancels retries.
    }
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
    await ledger.flush();
    assert.doesNotThrow(() => new RuntimeLedgerAdapter({ device_id: 'dev_task', persistDir }));
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('coalesced async flushes prune oldest terminal records while retaining running and cleanup_pending entries', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-prune-'));
  try {
    const ledger = new RuntimeLedgerAdapter({
      device_id: 'dev_prune',
      persistDir,
      maxTerminalPerCollection: 3,
    });

    // Protected records recorded first (oldest timestamps)
    ledger.recordSession({ session_id: 'ses_open', cwd: '/tmp', status: 'open' });
    ledger.recordJob({ job_id: 'job_running', session_id: 'ses_open', state: 'running' });
    ledger.recordJob({
      job_id: 'job_quarantined',
      session_id: 'ses_open',
      state: 'lost',
      cleanup_pending: true,
    });
    ledger.recordTask({ task_id: 'task_running', session_id: 'ses_open', status: 'running' });

    // Terminal records exceeding the retention cap of 3
    for (let i = 0; i < 6; i += 1) {
      ledger.recordSession({ session_id: `ses_term_${i}`, cwd: '/tmp', status: 'exited' });
      ledger.recordJob({
        job_id: `job_term_${i}`,
        session_id: 'ses_open',
        state: i % 2 === 0 ? 'exited' : 'failed',
      });
      ledger.recordTask({
        task_id: `task_term_${i}`,
        session_id: 'ses_open',
        status: i % 2 === 0 ? 'done' : 'rejected',
      });
    }

    await ledger.flush();
    const raw = await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8');
    const saved = parseRuntimeLedger(raw, 'dev_prune');

    assert.deepEqual(
      saved.sessions.map((s) => s.session_id),
      ['ses_open', 'ses_term_3', 'ses_term_4', 'ses_term_5']
    );
    assert.deepEqual(
      saved.jobs.map((j) => j.job_id),
      ['job_running', 'job_quarantined', 'job_term_3', 'job_term_4', 'job_term_5']
    );
    assert.equal(
      saved.jobs.find((j) => j.job_id === 'job_quarantined')?.cleanup_pending,
      true
    );
    assert.deepEqual(
      saved.tasks.map((t) => t.task_id),
      ['task_running', 'task_term_3', 'task_term_4', 'task_term_5']
    );
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('JobSupervisor.dispose() synchronously flushes pending supervisor_dispose state and leaves no background writes', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-dispose-'));
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-dispose-cwd-'));
  const deviceId = newId('dev');
  const ledgerErrors = [];
  const runtimeLedger = new RuntimeLedgerAdapter({
    device_id: deviceId,
    persistDir,
    onError: (err) => ledgerErrors.push(err),
  });
  const supervisor = new JobSupervisor({
    device_id: deviceId,
    host: 'test',
    persistDir,
    runtimeLedger,
    policy: Policy.trusted({ capabilities: ['process.shell'] }),
  });
  try {
    const session = supervisor.openSession({ device_id: deviceId, cwd });
    const job = supervisor.spawnSync({
      device_id: deviceId,
      session_id: session.session_id,
      command: 'sleep 8',
      wait: 'timeout',
      timeoutMs: 5000,
    });
    const closed = new Promise((resolve) => job.child.once('close', resolve));

    supervisor.dispose();

    // Immediately persisted on disk synchronously without needing await flush()
    const raw = JSON.parse(await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'));
    const persisted = raw.jobs.find((entry) => entry.job_id === job.job_id);
    assert.equal(persisted?.state, 'cancelled');
    assert.equal(persisted?.reason, 'supervisor_dispose');

    // Immediately tear down persistDir; no late background flush should error
    await fs.rm(persistDir, { recursive: true, force: true });
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(ledgerErrors, []);
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('recordJob does not call synchronous fs.fsyncSync on the hot path', async (t) => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-nofsync-'));
  try {
    const ledger = new RuntimeLedgerAdapter({ device_id: 'dev_hotpath', persistDir });
    const fsyncSpy = t.mock.method(fsSync, 'fsyncSync', () => {
      throw new Error('fs.fsyncSync must not run synchronously during recordJob');
    });

    for (let i = 0; i < 20; i += 1) {
      ledger.recordJob({
        job_id: `job_hot_${i}`,
        session_id: 'ses_hot',
        state: i % 2 === 0 ? 'running' : 'exited',
      });
    }
    assert.equal(fsyncSpy.mock.callCount(), 0);

    await ledger.flush();
    assert.equal(fsyncSpy.mock.callCount(), 0);

    const saved = JSON.parse(await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'));
    assert.equal(saved.jobs.length, 20);
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('dispose() during an in-flight async write never lets an older snapshot overwrite the newest ledger state', async (t) => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-inflight-'));
  try {
    const ledgerErrors = [];
    const ledger = new RuntimeLedgerAdapter({
      device_id: 'dev_inflight',
      persistDir,
      onError: (err) => ledgerErrors.push(err),
    });

    const originalWriteFile = fs.writeFile;
    let signalWriteStarted;
    const writeStarted = new Promise((resolve) => {
      signalWriteStarted = resolve;
    });
    let releaseWrite;
    const writeReleased = new Promise((resolve) => {
      releaseWrite = resolve;
    });
    let pausedOnce = false;

    t.mock.method(fs, 'writeFile', async (filePath, data, options) => {
      const target = String(filePath);
      if (!pausedOnce && target.startsWith(persistDir) && target.includes('runtime.json.tmp-')) {
        pausedOnce = true;
        signalWriteStarted();
        await writeReleased;
      }
      return originalWriteFile.call(fs, filePath, data, options);
    });

    // Queue an initial running state whose async flush pauses inside fsp.writeFile.
    ledger.recordJob({
      job_id: 'job_race',
      session_id: 'ses_race',
      state: 'running',
    });
    await writeStarted;

    // While the older async write is in flight, record a newer terminal state and dispose().
    ledger.recordJob(
      {
        job_id: 'job_race',
        session_id: 'ses_race',
        state: 'cancelled',
      },
      'supervisor_dispose'
    );
    ledger.dispose();

    // Release the superseded async write and let its promise settle.
    releaseWrite();
    await ledger.flush();

    const saved = JSON.parse(await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'));
    const job = saved.jobs.find((entry) => entry.job_id === 'job_race');
    assert.equal(job?.state, 'cancelled');
    assert.equal(job?.reason, 'supervisor_dispose');
    assert.deepEqual(ledgerErrors, []);

    const remainingFiles = await fs.readdir(persistDir);
    assert.deepEqual(remainingFiles, ['runtime.json']);
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('async flush serializes atomic rename synchronously so dispose() cannot race with an in-flight rename', async (t) => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-rename-race-'));
  try {
    const ledgerErrors = [];
    const ledger = new RuntimeLedgerAdapter({
      device_id: 'dev_rename_race',
      persistDir,
      onError: (err) => ledgerErrors.push(err),
    });

    const originalWriteFile = fs.writeFile;
    const originalRenameSync = fsSync.renameSync;
    const asyncRenameSpy = t.mock.method(fs, 'rename');
    const syncRenameSpy = t.mock.method(fsSync, 'renameSync', (src, dest) =>
      originalRenameSync.call(fsSync, src, dest)
    );
    let interleaved = false;

    t.mock.method(fs, 'writeFile', async (filePath, data, options) => {
      const result = await originalWriteFile.call(fs, filePath, data, options);
      const target = String(filePath);
      if (!interleaved && target.startsWith(persistDir) && target.includes('runtime.json.tmp-')) {
        interleaved = true;
        // Temp file is now written on disk; interleave dispose() right before
        // _writeAtomicAsync reaches the generation check and fs.renameSync().
        ledger.recordJob(
          {
            job_id: 'job_rename_race',
            session_id: 'ses_rename_race',
            state: 'cancelled',
          },
          'supervisor_dispose'
        );
        ledger.dispose();
      }
      return result;
    });

    ledger.recordJob({
      job_id: 'job_rename_race',
      session_id: 'ses_rename_race',
      state: 'running',
    });
    await ledger.flush();

    assert.equal(interleaved, true);
    assert.equal(asyncRenameSpy.mock.callCount(), 0);
    assert.equal(syncRenameSpy.mock.callCount(), 1);

    const saved = JSON.parse(await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'));
    const job = saved.jobs.find((entry) => entry.job_id === 'job_rename_race');
    assert.equal(job?.state, 'cancelled');
    assert.equal(job?.reason, 'supervisor_dispose');
    assert.deepEqual(ledgerErrors, []);

    const remainingFiles = await fs.readdir(persistDir);
    assert.deepEqual(remainingFiles, ['runtime.json']);
  } finally {
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('failed background flush automatically retries and persists restored batch without another record call', async (t) => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-retry-'));
  const ledgerErrors = [];
  const ledger = new RuntimeLedgerAdapter({
    device_id: 'dev_retry',
    persistDir,
    retryBaseDelayMs: 15,
    retryMaxDelayMs: 60,
    onError: (err) => ledgerErrors.push(err),
  });
  try {
    const originalWriteFile = fs.writeFile;
    let writeAttempts = 0;
    let resolveRetryWrite;
    const retryWriteCompleted = new Promise((resolve) => {
      resolveRetryWrite = resolve;
    });

    t.mock.method(fs, 'writeFile', async (filePath, data, options) => {
      const target = String(filePath);
      if (target.startsWith(persistDir) && target.includes('runtime.json.tmp-')) {
        writeAttempts += 1;
        if (writeAttempts === 1) {
          const err = new Error('transient disk write failure');
          err.code = 'EAGAIN';
          throw err;
        }
        const result = await originalWriteFile.call(fs, filePath, data, options);
        resolveRetryWrite();
        return result;
      }
      return originalWriteFile.call(fs, filePath, data, options);
    });

    ledger.recordJob({
      job_id: 'job_retry',
      session_id: 'ses_retry',
      state: 'running',
    });

    let timeoutId;
    try {
      await Promise.race([
        retryWriteCompleted,
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('timed out waiting for retry flush')), 2000);
        }),
      ]);
    } finally {
      clearTimeout(timeoutId);
    }
    // Wait for the retry flush to finish its rename and clear pending state.
    const deadline = Date.now() + 1000;
    let raw = null;
    while (Date.now() < deadline) {
      try {
        raw = await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8');
        break;
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    assert.equal(writeAttempts, 2);
    assert.equal(ledgerErrors.length, 1);
    assert.match(ledgerErrors[0].message, /transient disk write failure/);
    assert.ok(raw, 'expected retried background flush to persist runtime.json');
    const saved = parseRuntimeLedger(raw, 'dev_retry');
    assert.equal(saved.jobs.find((entry) => entry.job_id === 'job_retry')?.state, 'running');
  } finally {
    ledger.dispose();
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('concurrent RuntimeLedgerAdapter instances sharing a persistDir serialize writes without clobbering records', async (t) => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-concurrent-'));
  const ledgerA = new RuntimeLedgerAdapter({ device_id: 'dev_shared', persistDir });
  const ledgerB = new RuntimeLedgerAdapter({ device_id: 'dev_shared', persistDir });
  try {
    const originalWriteFile = fs.writeFile;
    let writeCount = 0;
    let signalFirstWriteStarted;
    const firstWriteStarted = new Promise((resolve) => {
      signalFirstWriteStarted = resolve;
    });
    let releaseFirstWrite;
    const firstWriteReleased = new Promise((resolve) => {
      releaseFirstWrite = resolve;
    });

    t.mock.method(fs, 'writeFile', async (filePath, data, options) => {
      const target = String(filePath);
      if (target.startsWith(persistDir) && target.includes('runtime.json.tmp-')) {
        writeCount += 1;
        if (writeCount === 1) {
          signalFirstWriteStarted();
          await firstWriteReleased;
        }
      }
      return originalWriteFile.call(fs, filePath, data, options);
    });

    ledgerA.recordSession({ session_id: 'ses_a', cwd: '/tmp', status: 'open' });
    ledgerA.recordJob({ job_id: 'job_a', session_id: 'ses_a', state: 'running' });
    await firstWriteStarted;

    ledgerB.recordSession({ session_id: 'ses_b', cwd: '/tmp', status: 'open' });
    ledgerB.recordJob({ job_id: 'job_b', session_id: 'ses_b', state: 'running' });
    const flushB = ledgerB.flush();

    // Give ledgerB a chance to attempt a concurrent write; the per-file lock must hold it.
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(writeCount, 1);

    releaseFirstWrite();
    await Promise.all([ledgerA.flush(), flushB]);

    assert.equal(writeCount, 2);
    const saved = parseRuntimeLedger(
      await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'),
      'dev_shared'
    );
    assert.deepEqual(
      saved.sessions.map((entry) => entry.session_id).sort(),
      ['ses_a', 'ses_b']
    );
    assert.deepEqual(
      saved.jobs.map((entry) => entry.job_id).sort(),
      ['job_a', 'job_b']
    );
  } finally {
    ledgerA.dispose();
    ledgerB.dispose();
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('in-flight async write on one adapter never overwrites another adapter dispose/flushSync state', async (t) => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-cross-sync-'));
  const ledgerA = new RuntimeLedgerAdapter({ device_id: 'dev_cross', persistDir });
  const ledgerB = new RuntimeLedgerAdapter({ device_id: 'dev_cross', persistDir });
  try {
    const originalWriteFile = fs.writeFile;
    let signalWritePaused;
    const writePaused = new Promise((resolve) => {
      signalWritePaused = resolve;
    });
    let releaseWrite;
    const writeReleased = new Promise((resolve) => {
      releaseWrite = resolve;
    });
    let pausedOnce = false;

    t.mock.method(fs, 'writeFile', async (filePath, data, options) => {
      const target = String(filePath);
      if (!pausedOnce && target.startsWith(persistDir) && target.includes('runtime.json.tmp-')) {
        pausedOnce = true;
        signalWritePaused();
        await writeReleased;
      }
      return originalWriteFile.call(fs, filePath, data, options);
    });

    ledgerA.recordJob({ job_id: 'job_shared', session_id: 'ses_cross', state: 'running' });
    ledgerA.recordJob({ job_id: 'job_a_only', session_id: 'ses_cross', state: 'running' });
    await writePaused;

    // Adapter B synchronously flushes a newer state for job_shared plus its own record.
    ledgerB.recordJob(
      { job_id: 'job_shared', session_id: 'ses_cross', state: 'cancelled' },
      'supervisor_dispose'
    );
    ledgerB.recordJob({ job_id: 'job_b_only', session_id: 'ses_cross', state: 'exited' });
    ledgerB.dispose();

    releaseWrite();
    await ledgerA.flush();

    const saved = parseRuntimeLedger(
      await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'),
      'dev_cross'
    );
    const sharedJob = saved.jobs.find((entry) => entry.job_id === 'job_shared');
    assert.equal(sharedJob?.state, 'cancelled');
    assert.equal(sharedJob?.reason, 'supervisor_dispose');
    assert.equal(saved.jobs.find((entry) => entry.job_id === 'job_b_only')?.state, 'exited');
    assert.equal(saved.jobs.find((entry) => entry.job_id === 'job_a_only')?.state, 'running');
    assert.deepEqual(await fs.readdir(persistDir), ['runtime.json']);
  } finally {
    ledgerA.dispose();
    ledgerB.dispose();
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('new record calls do not reset retry attempts when background flushes keep failing', async (t) => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-runtime-retry-cap-'));
  const ledger = new RuntimeLedgerAdapter({
    device_id: 'dev_retry_cap',
    persistDir,
    retryBaseDelayMs: 10,
    retryMaxDelayMs: 15,
    maxRetryAttempts: 2,
    onError: () => {
      // Expected persistent failure in this test.
    },
  });
  try {
    const originalWriteFile = fs.writeFile;
    let shouldFail = true;
    let attempts = 0;

    t.mock.method(fs, 'writeFile', async (filePath, data, options) => {
      const target = String(filePath);
      if (target.startsWith(persistDir) && target.includes('runtime.json.tmp-')) {
        attempts += 1;
        if (shouldFail) {
          const err = new Error('persistent disk write failure');
          err.code = 'EAGAIN';
          throw err;
        }
      }
      return originalWriteFile.call(fs, filePath, data, options);
    });

    ledger.recordJob({ job_id: 'job_cap_1', session_id: 'ses_cap', state: 'running' });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(attempts, 3);

    // Subsequent record calls while still failing must not reset the retry cap.
    ledger.recordSession({ session_id: 'ses_cap', cwd: '/tmp', status: 'open' });
    ledger.recordTask({ task_id: 'task_cap_1', session_id: 'ses_cap', status: 'running' });
    await new Promise((resolve) => setTimeout(resolve, 90));
    assert.equal(attempts, 4);

    // Once persistence recovers, a successful flush persists all pending records.
    shouldFail = false;
    await ledger.flush();
    const saved = parseRuntimeLedger(
      await fs.readFile(path.join(persistDir, 'runtime.json'), 'utf8'),
      'dev_retry_cap'
    );
    assert.equal(saved.jobs.find((entry) => entry.job_id === 'job_cap_1')?.state, 'running');
    assert.equal(saved.tasks.find((entry) => entry.task_id === 'task_cap_1')?.state, 'running');
  } finally {
    try {
      ledger.dispose();
    } catch {
      // Best-effort teardown.
    }
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});
