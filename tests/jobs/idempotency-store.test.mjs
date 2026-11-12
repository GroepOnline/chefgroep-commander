import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { IdempotencyConflictError, IdempotencyStore } from '../../packages/jobs/src/index.js';

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-idempotency-'));
  return { dir, file: path.join(dir, 'idempotency.json') };
}

test('same identity and fingerprint returns canonical in-process result', () => {
  const store = new IdempotencyStore();
  const result = { status: 'exited', stdout: 'ok', nested: { value: 1 } };
  store.put('request:req-1', 'a'.repeat(64), result);
  const hit = store.get('request:req-1', 'a'.repeat(64));
  assert.deepEqual(hit.result, result);
  assert.equal(hit.persisted_redacted, false);
  hit.result.nested.value = 9;
  assert.equal(store.get('request:req-1', 'a'.repeat(64)).result.nested.value, 1);
});

test('same identity with different semantic fingerprint fails closed', () => {
  const store = new IdempotencyStore();
  store.put('idempotency:deploy-1', 'a'.repeat(64), { ok: true });
  assert.throws(() => store.get('idempotency:deploy-1', 'b'.repeat(64)), IdempotencyConflictError);
  assert.throws(() => store.put('idempotency:deploy-1', 'b'.repeat(64), { ok: false }), IdempotencyConflictError);
});

test('persistent store prevents duplicate execution after restart without persisting raw output or secrets', () => {
  const { dir, file } = tempFile();
  try {
    const first = new IdempotencyStore({ filePath: file });
    first.put('request:req-2', 'c'.repeat(64), {
      status: 'exited', stdout: 'token=supersecretvalue', stderr: 'ghp_abcdefghijklmnopqrstuvwxyz',
      authorization: 'Bearer abcdefghijklmnopqrstuvwxyz', nested: { password: 'hunter2' },
    });
    const disk = fs.readFileSync(file, 'utf8');
    assert.equal(disk.includes('supersecretvalue'), false);
    assert.equal(disk.includes('ghp_abcdefghijklmnopqrstuvwxyz'), false);
    assert.equal(disk.includes('hunter2'), false);
    assert.equal(disk.includes('abcdefghijklmnopqrstuvwxyz'), false);

    const restarted = new IdempotencyStore({ filePath: file });
    const hit = restarted.get('request:req-2', 'c'.repeat(64));
    assert.equal(hit.persisted_redacted, true);
    assert.equal(hit.result.stdout, '[REDACTED_CACHED_OUTPUT]');
    assert.equal(hit.result.stderr, '[REDACTED_CACHED_OUTPUT]');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an expired identity can be reused by a different fingerprint', () => {
  let now = 2_000;
  const store = new IdempotencyStore({ ttlMs: 100, now: () => now });
  store.put('request:reuse', 'a'.repeat(64), { n: 1 });
  now += 101;
  // Expired entries are pruned before the conflict check: no false conflict.
  store.put('request:reuse', 'b'.repeat(64), { n: 2 });
  assert.equal(store.get('request:reuse', 'b'.repeat(64)).result.n, 2);
});

test('ttl and max-entry bounds prune old entries deterministically', () => {
  let now = 1000;
  const store = new IdempotencyStore({ ttlMs: 100, maxEntries: 2, now: () => now });
  store.put('request:a', 'a'.repeat(64), { n: 1 });
  now += 1;
  store.put('request:b', 'b'.repeat(64), { n: 2 });
  now += 1;
  store.put('request:c', 'c'.repeat(64), { n: 3 });
  assert.equal(store.size(), 2);
  assert.equal(store.get('request:a', 'a'.repeat(64)), null);
  now = 1200;
  assert.equal(store.size(), 0);
});

test('malformed persistent state fails closed', () => {
  const { dir, file } = tempFile();
  try {
    fs.writeFileSync(file, '{not json');
    assert.throws(() => new IdempotencyStore({ filePath: file }), /malformed/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
