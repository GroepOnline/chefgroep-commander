import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { newId } from '../../packages/protocol/src/index.js';
import { AuditStore, TamperError } from '../../packages/audit/src/index.js';

test('bit-flip of a stored row is detected by verifyChain', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-tamper-'));
  const dbPath = path.join(dir, 'audit.sqlite');
  const store = new AuditStore({ path: dbPath });
  try {
    const address = {
      device_id: newId('dev'),
      session_id: newId('ses'),
      job_id: newId('job'),
    };
    store.append({ ...address, type: 'job.start', redacted_summary: 'one' });
    store.append({ ...address, type: 'job.exit', redacted_summary: 'two' });
    store.append({ ...address, type: 'file.write', redacted_summary: 'three' });
    assert.equal(store.verifyChain().ok, true);

    const row = store.db.prepare('SELECT seq, canonical_json FROM events WHERE seq = 2').get();
    const json = Buffer.from(row.canonical_json, 'utf8');
    json[json.length - 2] = json[json.length - 2] ^ 0x01;
    const flipped = json.toString('utf8');
    assert.notEqual(flipped, row.canonical_json);

    store._dropAppendTriggersForTest();
    store.db.prepare('UPDATE events SET canonical_json = ? WHERE seq = 2').run(flipped);

    assert.throws(() => store.verifyChain(), TamperError);
    assert.throws(() => store.verifyChain(), /event_hash mismatch at seq 2/);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
