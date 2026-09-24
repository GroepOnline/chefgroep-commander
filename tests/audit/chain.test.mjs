import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GENESIS_HASH, chainHash, newId } from '../../packages/protocol/src/index.js';
import { AuditStore } from '../../packages/audit/src/index.js';

async function withStore(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-audit-'));
  const store = new AuditStore({ dir });
  try {
    return await fn(store, dir);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function addr() {
  return { device_id: newId('dev'), session_id: newId('ses'), job_id: newId('job') };
}

test('hash chain starts at genesis and links events', async () => {
  await withStore(async (store) => {
    const a = addr();
    const first = store.append({
      ...a,
      type: 'job.start',
      action: 'start',
      status: 'running',
      redacted_summary: 'job start',
    });
    const second = store.append({
      ...a,
      type: 'job.exit',
      action: 'exit',
      status: 'exited',
      redacted_summary: 'job exit',
    });
    assert.equal(first.previous_hash, GENESIS_HASH);
    assert.equal(second.previous_hash, first.event_hash);
    assert.match(first.audit_id, /^aud_[0-9a-f]{32}$/);
    const verified = store.verifyChain();
    assert.equal(verified.ok, true);
    assert.equal(verified.count, 2);
    assert.equal(verified.head_hash, second.event_hash);
    const head = store.head();
    const parsed = JSON.parse(head.canonical_json);
    assert.equal(chainHash(head.previous_hash, head.canonical_json), head.event_hash);
    assert.equal(parsed.seq, 2);
    assert.equal(parsed.stdout, undefined);
    const recent = store.listRecent(1);
    assert.equal(recent.length, 1);
    assert.equal(recent[0].audit_id, second.audit_id);
    assert.equal(recent[0].redacted_summary, 'job exit');
    assert.equal('canonical_json' in recent[0], false);
    assert.throws(() => store.listRecent(0), /between 1 and 500/);
  });
});

test('application triggers reject in-place updates', async () => {
  await withStore(async (store) => {
    store.append({ ...addr(), type: 'file.write', redacted_summary: 'wrote note' });
    assert.throws(
      () => store.db.exec("UPDATE events SET redacted_summary = 'tamper'"),
      /append-only/,
    );
    assert.throws(() => store.db.exec('DELETE FROM events'), /append-only/);
    assert.equal(store.verifyChain().count, 1);
  });
});
