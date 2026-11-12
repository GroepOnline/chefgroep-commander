import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { newId } from '../../packages/protocol/src/index.js';
import {
  AuditPathError,
  AuditStore,
  TamperError,
  assertIsolatedAuditPath,
  verifyAuditFile,
} from '../../packages/audit/src/index.js';

test('checkpoint verification helper matches the chain head', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-ckpt-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const store = new AuditStore({ path: dbPath });
  try {
    const address = {
      device_id: newId('dev'),
      session_id: newId('ses'),
      job_id: newId('job'),
    };
    store.append({ ...address, type: 'job.start', redacted_summary: 'start' });
    const exit = store.append({ ...address, type: 'job.exit', redacted_summary: 'exit' });
    const cp = store.checkpoint();
    assert.equal(cp.event_hash, exit.event_hash);
    assert.equal(store.verifyCheckpoint(cp.seq).ok, true);
    const fileCheck = verifyAuditFile(dbPath);
    assert.equal(fileCheck.head_hash, exit.event_hash);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('verifyAuditFile fails closed on a missing path instead of fabricating an empty DB', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-verify-missing-'));
  const missing = path.join(dir, 'deleted-audit.db');
  try {
    const check = verifyAuditFile(missing);
    assert.equal(check.ok, false);
    assert.equal(check.missing, true);
    await assert.rejects(fs.access(missing));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('checkpoint fails after a bit-flip even if the checkpoint row is unchanged', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-ckpt-tamper-'));
  const store = new AuditStore({ dir });
  try {
    const address = {
      device_id: newId('dev'),
      session_id: newId('ses'),
      job_id: newId('job'),
    };
    store.append({ ...address, type: 'file.write', redacted_summary: 'alpha' });
    const cp = store.checkpoint();
    store._dropAppendTriggersForTest();
    const row = store.db.prepare('SELECT canonical_json FROM events WHERE seq = 1').get();
    const json = Buffer.from(row.canonical_json, 'utf8');
    json[10] = json[10] ^ 0x01;
    store.db.prepare('UPDATE events SET canonical_json = ? WHERE seq = 1').run(json.toString('utf8'));
    assert.throws(() => store.verifyCheckpoint(cp.seq), TamperError);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('refuses symlink aliases into Desktop Commander home state before creating descendants', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-home-symlink-'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  const banned = path.join(home, '.desktop-commander-device');
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-alias-'));
  const alias = path.join(outside, 'audit-alias');
  const nested = path.join(alias, 'nested', 'audit.sqlite');
  try {
    await fs.mkdir(banned, { recursive: true });
    await fs.symlink(banned, alias, 'dir');
    assert.throws(() => assertIsolatedAuditPath(nested), AuditPathError);
    assert.throws(() => new AuditStore({ dir: path.dirname(nested) }), AuditPathError);
    await assert.rejects(fs.access(path.join(banned, 'nested')));
  } finally {
    process.env.HOME = prev;
    await fs.rm(outside, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('refuses the live Desktop Commander home state directories', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-home-'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    const banned = path.join(home, '.claude-server-commander', 'audit.sqlite');
    assert.throws(() => assertIsolatedAuditPath(banned), AuditPathError);
    const device = path.join(home, '.desktop-commander-device', 'audit.sqlite');
    assert.throws(() => new AuditStore({ path: device }), AuditPathError);
  } finally {
    process.env.HOME = prev;
    await fs.rm(home, { recursive: true, force: true });
  }
});
