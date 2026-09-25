import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { newId } from '../../packages/protocol/src/index.js';
import { AuditStore } from '../../packages/audit/src/index.js';

test('FTS5 matches redacted summaries and not raw stdout or secrets', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-fts-'));
  const store = new AuditStore({ dir });
  try {
    const address = {
      device_id: newId('dev'),
      session_id: newId('ses'),
      job_id: newId('job'),
    };
    const github = `ghp_${'a'.repeat(36)}`;
    const jwt = `${'ey' + 'J' + 'a'.repeat(12)}.${'b'.repeat(12)}.${'c'.repeat(12)}`;
    store.append({
      ...address,
      type: 'file.write',
      action: 'write',
      status: 'ok',
      redacted_summary: `wrotefilemeta ${github} ${jwt}`,
    });
    assert.throws(
      () =>
        store.append({
          ...address,
          type: 'job.exit',
          stdout: 'raw terminal dump',
          redacted_summary: 'should fail',
        }),
      /must not include stdout/,
    );
    const blob = store.putBlob('RAW_STDOUT_SHOULD_NOT_BE_IN_FTS');
    assert.match(blob.id, /^sha256:/);

    const hits = store.searchFts('wrotefilemeta');
    assert.equal(hits.length, 1);
    assert.match(hits[0].redacted_summary, /wrotefilemeta/);
    assert.doesNotMatch(hits[0].redacted_summary, /ghp_/);
    assert.doesNotMatch(hits[0].redacted_summary, /eyJ/);
    assert.match(hits[0].redacted_summary, /REDACTED_GITHUB/);
    assert.match(hits[0].redacted_summary, /REDACTED_JWT/);

    assert.equal(store.searchFts('ghp_').length, 0);
    assert.equal(store.searchFts('eyJ').length, 0);
    assert.equal(store.searchFts('RAW_STDOUT_SHOULD_NOT_BE_IN_FTS').length, 0);
    assert.equal(store.searchFts('raw terminal dump').length, 0);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
