import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  AuditConfigError,
  AuditStore,
  resolveAuditSynchronous,
} from '../../packages/audit/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeEvent(summary = 'wal-test') {
  return {
    device_id: newId('dev'),
    session_id: newId('ses'),
    job_id: newId('job'),
    type: 'job.result',
    action: 'run',
    status: 'exited',
    redacted_summary: summary,
  };
}

test('on-disk AuditStore enables WAL mode and defaults to synchronous=NORMAL (1)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-wal-default-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const store = new AuditStore({ path: dbPath });
  try {
    const journal = store.db.prepare('PRAGMA journal_mode').get();
    const sync = store.db.prepare('PRAGMA synchronous').get();
    assert.equal(journal.journal_mode, 'wal');
    assert.equal(sync.synchronous, 1);
    assert.equal(store.synchronous, 'NORMAL');
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test(':memory: AuditStore skips WAL changes and reports journal_mode=memory', () => {
  const store = new AuditStore({ path: ':memory:' });
  try {
    const journal = store.db.prepare('PRAGMA journal_mode').get();
    assert.equal(journal.journal_mode, 'memory');
    assert.equal(store.synchronous, 'NORMAL');
    const rec = store.append(makeEvent('mem-event'));
    assert.equal(rec.seq, 1);
    assert.equal(store.verifyChain().ok, true);
  } finally {
    store.close();
  }
});

test('synchronous=FULL is supported via constructor option and COMMANDER_AUDIT_SYNCHRONOUS', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-wal-full-'));
  const dbPath = path.join(dir, 'audit.sqlite');

  const optStore = new AuditStore({ path: dbPath, synchronous: 'FULL' });
  try {
    assert.equal(optStore.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(optStore.db.prepare('PRAGMA synchronous').get().synchronous, 2);
    assert.equal(optStore.synchronous, 'FULL');
  } finally {
    optStore.close();
  }

  const envOptionStore = new AuditStore({
    path: dbPath,
    env: { COMMANDER_AUDIT_SYNCHRONOUS: 'FULL' },
  });
  try {
    assert.equal(envOptionStore.db.prepare('PRAGMA synchronous').get().synchronous, 2);
    assert.equal(envOptionStore.synchronous, 'FULL');
  } finally {
    envOptionStore.close();
  }

  const previous = process.env.COMMANDER_AUDIT_SYNCHRONOUS;
  process.env.COMMANDER_AUDIT_SYNCHRONOUS = 'FULL';
  let processEnvStore;
  let overrideStore;
  try {
    processEnvStore = new AuditStore({ path: dbPath });
    assert.equal(processEnvStore.db.prepare('PRAGMA synchronous').get().synchronous, 2);
    assert.equal(processEnvStore.synchronous, 'FULL');

    overrideStore = new AuditStore({ path: dbPath, synchronous: 'NORMAL' });
    assert.equal(overrideStore.db.prepare('PRAGMA synchronous').get().synchronous, 1);
    assert.equal(overrideStore.synchronous, 'NORMAL');
  } finally {
    overrideStore?.close();
    processEnvStore?.close();
    if (previous === undefined) delete process.env.COMMANDER_AUDIT_SYNCHRONOUS;
    else process.env.COMMANDER_AUDIT_SYNCHRONOUS = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('invalid synchronous values fail closed with AuditConfigError without creating a DB file', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-wal-invalid-'));
  const dbPath = path.join(dir, 'should-not-exist.sqlite');
  try {
    for (const invalid of ['OFF', 'EXTRA', '0', '1', '2', '', '   ', null, 1, 2, {}]) {
      assert.throws(
        () => new AuditStore({ path: dbPath, synchronous: invalid }),
        AuditConfigError
      );
      assert.throws(
        () => resolveAuditSynchronous({ synchronous: invalid }),
        AuditConfigError
      );
    }
    for (const invalidEnv of ['OFF', 'EXTRA', '0', '1', '2', '   ']) {
      assert.throws(
        () => new AuditStore({ path: dbPath, env: { COMMANDER_AUDIT_SYNCHRONOUS: invalidEnv } }),
        AuditConfigError
      );
    }
    await assert.rejects(fs.access(dbPath), { code: 'ENOENT' });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('head() and append() reuse cached prepared statements instead of re-preparing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-stmt-cache-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const store = new AuditStore({ path: dbPath });
  try {
    let prepareCalls = 0;
    const originalPrepare = store.db.prepare.bind(store.db);
    store.db.prepare = (...args) => {
      prepareCalls += 1;
      return originalPrepare(...args);
    };

    assert.equal(store.head(), null);
    for (let i = 0; i < 10; i++) {
      const rec = store.append(makeEvent(`cached-${i}`));
      assert.equal(rec.seq, i + 1);
      const head = store.head();
      assert.equal(Number(head.seq), i + 1);
    }
    assert.equal(prepareCalls, 0);

    store.db.prepare = originalPrepare;
    const verified = store.verifyChain();
    assert.equal(verified.ok, true);
    assert.equal(verified.count, 10);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('reopening an already-WAL database skips writer lock while another connection holds BEGIN IMMEDIATE', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-wal-reopen-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const first = new AuditStore({ path: dbPath });
  first.append(makeEvent('initial'));
  let reopened;
  try {
    first.db.exec('BEGIN IMMEDIATE');
    reopened = new AuditStore({ path: dbPath });
    assert.equal(reopened.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(reopened.db.prepare('PRAGMA synchronous').get().synchronous, 1);
    assert.equal(Number(reopened.head().seq), 1);
  } finally {
    reopened?.close();
    first.db.exec('ROLLBACK');
    first.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('existing DELETE-mode audit database upgrades cleanly to WAL on open', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-wal-upgrade-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const initial = new AuditStore({ path: dbPath });
  initial.append(makeEvent('before-downgrade'));
  initial.close();

  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec('PRAGMA journal_mode = DELETE');
    assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
  } finally {
    raw.close();
  }

  const upgraded = new AuditStore({ path: dbPath });
  try {
    assert.equal(upgraded.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    upgraded.append(makeEvent('after-upgrade'));
    const verified = upgraded.verifyChain();
    assert.equal(verified.ok, true);
    assert.equal(verified.count, 2);
  } finally {
    upgraded.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('concurrent multi-process appends succeed in WAL mode with intact hash chain', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-wal-mp-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const bootstrap = new AuditStore({ path: dbPath });
  bootstrap.close();

  const runWorker = (prefix, synchronous) =>
    new Promise((resolve, reject) => {
      const script = `
        import { AuditStore } from ${JSON.stringify(path.join(ROOT, 'packages/audit/src/index.js'))};
        import { newId } from ${JSON.stringify(path.join(ROOT, 'packages/protocol/src/index.js'))};
        const store = new AuditStore({ path: ${JSON.stringify(dbPath)}, synchronous: ${JSON.stringify(synchronous)} });
        const device_id = newId('dev');
        const session_id = newId('ses');
        try {
          for (let i = 0; i < 12; i++) {
            store.append({
              device_id,
              session_id,
              job_id: newId('job'),
              type: 'job.result',
              action: 'run',
              status: 'exited',
              redacted_summary: ${JSON.stringify(prefix)} + i,
            });
          }
        } finally {
          store.close();
        }
      `;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (buf) => {
        stderr += buf.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`worker ${prefix} exited ${code}: ${stderr}`));
      });
    });

  try {
    await Promise.all([
      runWorker('wal-normal-', 'NORMAL'),
      runWorker('wal-full-', 'FULL'),
    ]);
    const store = new AuditStore({ path: dbPath });
    try {
      assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      const verified = store.verifyChain();
      assert.equal(verified.ok, true);
      assert.equal(verified.count, 24);
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
