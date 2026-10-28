// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Policy } from '../../packages/policy/src/index.js';
import { AuditConfigError, AuditStore, AuditWriteError } from '../../packages/audit/src/index.js';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { runResultFromNative } from '../../packages/jobs/src/native-runner.js';
import { newId } from '../../packages/protocol/src/index.js';

async function withPersistedSupervisor(fn, { env } = {}) {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-audit-'));
  const cwd = persistDir;
  const device_id = newId('dev');
  const previous = process.env.COMMANDER_AUDIT_PATH;
  if (env?.COMMANDER_AUDIT_PATH !== undefined) {
    process.env.COMMANDER_AUDIT_PATH = env.COMMANDER_AUDIT_PATH;
  }
  let supervisor;
  try {
    supervisor = new JobSupervisor({ device_id, host: 'test', persistDir, policy: Policy.sandboxed({ capabilities: ['process.shell'] }) });
    const session = supervisor.openSession({ device_id, cwd });
    return await fn({ supervisor, session, device_id, persistDir });
  } finally {
    supervisor?.dispose();
    if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = previous;
    await fs.rm(persistDir, { recursive: true, force: true });
  }
}

test('Node JobSupervisor run with persistDir writes SQLite and returns audit_id', async () => {
  await withPersistedSupervisor(async ({ supervisor, session, device_id, persistDir }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'printf hello',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.match(result.audit_id, /^aud_[0-9a-f]{32}$/);
    const dbPath = path.join(persistDir, 'audit.sqlite');
    await fs.stat(dbPath);
    const hits = supervisor.auditStore.searchFts('hello');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].audit_id, result.audit_id);
    assert.doesNotMatch(JSON.stringify(supervisor.auditStore.head()), /CHEF_|SECRET=/);
  });
});

test('nonzero exit still returns a durable audit_id when persistDir is set', async () => {
  await withPersistedSupervisor(async ({ supervisor, session, device_id }) => {
    const { result } = await supervisor.run({
      device_id,
      session_id: session.session_id,
      command: 'false',
      wait: 'exit',
      timeoutMs: 5000,
    });
    assert.equal(result.status, 'exited');
    assert.notEqual(result.exit_code, 0);
    assert.match(result.audit_id, /^aud_[0-9a-f]{32}$/);
  });
});

test('snapshot and idle wait do not append a new chain event', async () => {
  await withPersistedSupervisor(async ({ supervisor, session, device_id, persistDir }) => {
    const job = supervisor.spawnSync({
      device_id,
      session_id: session.session_id,
      command: 'printf READY; sleep 8',
      wait: 'idle',
      idleMs: 150,
      timeoutMs: 5000,
    });
    const idle = await supervisor.waitFor(job, { wait: 'idle', idleMs: 150, timeoutMs: 5000 });
    assert.equal(idle.status, 'running');
    assert.equal(idle.audit_id, null);
    const snap = supervisor.snapshot({
      device_id,
      session_id: session.session_id,
      job_id: job.job_id,
    });
    assert.equal(snap.audit_id, null);
    assert.equal(supervisor.auditStore.head(), null);
    supervisor.cancel({ device_id, session_id: session.session_id, job_id: job.job_id });
  });
});

test('runResultFromNative without a store keeps audit_id null', () => {
  const result = runResultFromNative({
    device_id: 'dev-native',
    session_id: 'ses-native',
    job_id: 'job_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    pid: 12,
    state: 'exited',
    exit_code: 0,
    signal: null,
    stdout: 'ok',
    stderr: '',
  }, { waitReason: 'exit', durationMs: 3, cwd: '/tmp', host: 'test' });
  assert.equal(result.audit_id, null);
});

test('runResultFromNative with persistDir store returns non-null audit_id', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-audit-'));
  const store = new AuditStore({ dir });
  try {
    const result = runResultFromNative({
      device_id: newId('dev'),
      session_id: newId('ses'),
      job_id: newId('job'),
      pid: 12,
      state: 'exited',
      exit_code: 0,
      signal: null,
      stdout: 'native-ok',
      stderr: '',
    }, {
      waitReason: 'exit',
      durationMs: 3,
      cwd: '/tmp',
      host: 'test',
      auditStore: store,
      principal: 'gateway-machine-task',
    });
    assert.match(result.audit_id, /^aud_[0-9a-f]{32}$/);
    assert.equal(store.head().principal, 'gateway-machine-task');
    assert.equal(store.searchFts('native').length, 0);
    assert.equal(store.searchFts('exited').length, 1);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('COMMANDER_AUDIT_PATH=:memory: with persistDir fails closed before minting aud_*', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-mem-'));
  const previous = process.env.COMMANDER_AUDIT_PATH;
  process.env.COMMANDER_AUDIT_PATH = ':memory:';
  try {
    assert.throws(
      () => new JobSupervisor({ device_id: newId('dev'), host: 'test', persistDir }),
      AuditConfigError,
    );
  } finally {
    if (previous === undefined) delete process.env.COMMANDER_AUDIT_PATH;
    else process.env.COMMANDER_AUDIT_PATH = previous;
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('unwritable audit append is a structured failure not audit_id null success', async () => {
  const persistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-jobs-unwritable-'));
  const device_id = newId('dev');
  const broken = {
    append() {
      throw new Error('EACCES: audit sqlite is not writable');
    },
  };
  const supervisor = new JobSupervisor({
    device_id,
    host: 'test',
    persistDir,
    auditStore: broken,
    policy: Policy.sandboxed({ capabilities: ['process.shell'] }),
  });
  const session = supervisor.openSession({ device_id, cwd: persistDir });
  try {
    await assert.rejects(
      () =>
        supervisor.run({
          device_id,
          session_id: session.session_id,
          command: 'printf hello',
          wait: 'exit',
          timeoutMs: 5000,
        }),
      AuditWriteError,
    );
  } finally {
    supervisor.dispose();
    await fs.rm(persistDir, { recursive: true, force: true });
  }
});

test('append rejects events that spread stdout, stderr, env, or secrets', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-forbid-'));
  const store = new AuditStore({ dir });
  const address = {
    device_id: newId('dev'),
    session_id: newId('ses'),
    job_id: newId('job'),
  };
  try {
    assert.throws(
      () => store.append({ ...address, type: 'job.result', stdout: 'nope' }),
      /must not include stdout/,
    );
    assert.throws(
      () => store.append({ ...address, type: 'job.result', env: { TOKEN: 'x' } }),
      /must not include env/,
    );
    assert.throws(
      () => store.append({ ...address, type: 'job.result', secrets: ['TOKEN'] }),
      /must not include secrets/,
    );
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
