import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { AuditStore } from '../../packages/audit/src/index.js';
import { newId } from '../../packages/protocol/src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function appendWorker({ dbPath, count, prefix }) {
  const script = `
    import { AuditStore } from ${JSON.stringify(path.join(ROOT, 'packages/audit/src/index.js'))};
    const store = new AuditStore({ path: ${JSON.stringify(dbPath)} });
    const device_id = ${JSON.stringify(newId('dev'))};
    const session_id = ${JSON.stringify(newId('ses'))};
    try {
      for (let i = 0; i < ${Number(count)}; i++) {
        store.append({
          device_id,
          session_id,
          job_id: ${JSON.stringify(newId('job'))},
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
  return new Promise((resolve, reject) => {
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
      else reject(new Error(`append worker exited ${code}: ${stderr}`));
    });
  });
}

test('two processes append to the same audit.sqlite without duplicate seq', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-race-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const bootstrap = new AuditStore({ path: dbPath });
  bootstrap.close();
  try {
    await Promise.all([
      appendWorker({ dbPath, count: 8, prefix: 'left-' }),
      appendWorker({ dbPath, count: 8, prefix: 'right-' }),
    ]);
    const store = new AuditStore({ path: dbPath });
    try {
      const verified = store.verifyChain();
      assert.equal(verified.ok, true);
      assert.equal(verified.count, 16);
      const seqs = store.db.prepare('SELECT seq FROM events ORDER BY seq').all().map((row) => Number(row.seq));
      assert.deepEqual(seqs, Array.from({ length: 16 }, (_, i) => i + 1));
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('reopening initialized audit store does not require an active writer lock', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-reopen-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const first = new AuditStore({ path: dbPath });
  let reopened;
  try {
    first.db.exec('BEGIN IMMEDIATE');
    // SQLite permits independent readers during a RESERVED writer lock.
    // Initialization must not re-run DDL/INSERTs on every connection.
    reopened = new AuditStore({ path: dbPath });
    assert.equal(reopened.head(), null);
  } finally {
    reopened?.close();
    first.db.exec('ROLLBACK');
    first.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('reopening a partially initialized audit schema restores append-only guards', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-partial-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const first = new AuditStore({ path: dbPath });
  try {
    first.db.exec('DROP TRIGGER events_no_delete');
  } finally {
    first.close();
  }
  try {
    const reopened = new AuditStore({ path: dbPath });
    try {
      const names = reopened.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all().map(({ name }) => name);
      assert.ok(names.includes('events_no_delete'));
    } finally {
      reopened.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
