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

test('get and size perform zero disk writes when no entries expire, and persist once when pruning removes entries', (t) => {
  const { dir, file } = tempFile();
  try {
    let now = 10_000;
    const store = new IdempotencyStore({ filePath: file, ttlMs: 100, now: () => now });
    store.put('request:k1', 'a'.repeat(64), { status: 'exited', stdout: 'secret-output' });

    const writeSpy = t.mock.method(fs, 'writeFileSync');
    const renameSpy = t.mock.method(fs, 'renameSync');

    assert.equal(store.size(), 1);
    assert.equal(store.get('request:k1', 'a'.repeat(64)).result.stdout, 'secret-output');
    assert.equal(store.get('request:missing', 'b'.repeat(64)), null);
    assert.equal(writeSpy.mock.callCount(), 0);
    assert.equal(renameSpy.mock.callCount(), 0);

    // Advance past TTL: first read prunes the expired entry and persists once.
    now += 101;
    assert.equal(store.get('request:k1', 'a'.repeat(64)), null);
    assert.equal(writeSpy.mock.callCount(), 1);
    assert.equal(renameSpy.mock.callCount(), 1);

    // Subsequent reads perform zero writes again.
    assert.equal(store.size(), 0);
    assert.equal(writeSpy.mock.callCount(), 1);
    assert.equal(renameSpy.mock.callCount(), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('put writes disk once and reuses cached redacted snapshots without re-redacting existing entries', (t) => {
  const { dir, file } = tempFile();
  try {
    let now = 20_000;
    const store = new IdempotencyStore({ filePath: file, ttlMs: 1_000, maxEntries: 2, now: () => now });
    store.put('request:first', 'a'.repeat(64), { status: 'exited', stdout: 'first-out', token: 'secret-1' });

    // Wrap the existing entry's canonical result in a trap so any re-read during
    // subsequent size()/get(other)/put(other) calls would fail the test.
    const firstEntry = [...store.entries.values()][0];
    let existingResultReads = 0;
    const originalResult = firstEntry.result;
    Object.defineProperty(firstEntry, 'result', {
      configurable: true,
      enumerable: true,
      get() {
        existingResultReads += 1;
        return originalResult;
      },
    });

    const writeSpy = t.mock.method(fs, 'writeFileSync');
    const renameSpy = t.mock.method(fs, 'renameSync');

    now += 1;
    store.put('request:second', 'b'.repeat(64), { status: 'exited', stdout: 'second-out', password: 'secret-2' });
    assert.equal(writeSpy.mock.callCount(), 1);
    assert.equal(renameSpy.mock.callCount(), 1);
    assert.equal(existingResultReads, 0);

    // Inserting a third entry evicts the oldest entry (maxEntries=2) and still writes once.
    now += 1;
    store.put('request:third', 'c'.repeat(64), { status: 'exited', stdout: 'third-out' });
    assert.equal(writeSpy.mock.callCount(), 2);
    assert.equal(renameSpy.mock.callCount(), 2);
    assert.equal(existingResultReads, 0);
    assert.equal(store.size(), 2);

    const disk = fs.readFileSync(file, 'utf8');
    assert.equal(disk.includes('secret-1'), false);
    assert.equal(disk.includes('secret-2'), false);
    assert.equal(disk.includes('second-out'), false);
    assert.equal(disk.includes('third-out'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('put conflict persists only when pre-check pruning removed expired entries', (t) => {
  const { dir, file } = tempFile();
  try {
    let now = 30_000;
    const store = new IdempotencyStore({ filePath: file, ttlMs: 100, now: () => now });
    store.put('request:expiring', 'a'.repeat(64), { n: 1 });
    now += 50;
    store.put('request:active', 'b'.repeat(64), { n: 2 });

    const writeSpy = t.mock.method(fs, 'writeFileSync');
    const renameSpy = t.mock.method(fs, 'renameSync');

    // Conflict with no expired entries performs zero disk writes.
    assert.throws(() => store.put('request:active', 'c'.repeat(64), { n: 3 }), IdempotencyConflictError);
    assert.equal(writeSpy.mock.callCount(), 0);
    assert.equal(renameSpy.mock.callCount(), 0);

    // Advance so request:expiring expires while request:active stays live.
    now += 60;
    assert.throws(() => store.put('request:active', 'c'.repeat(64), { n: 3 }), IdempotencyConflictError);
    assert.equal(writeSpy.mock.callCount(), 1);
    assert.equal(renameSpy.mock.callCount(), 1);
    assert.equal(store.size(), 1);

    // Persisted file reflects the pruned state.
    const reloaded = new IdempotencyStore({ filePath: file, ttlMs: 100, now: () => now });
    assert.equal(reloaded.size(), 1);
    assert.equal(reloaded.get('request:expiring', 'a'.repeat(64)), null);
    assert.equal(reloaded.get('request:active', 'b'.repeat(64)).persisted_redacted, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reloaded entries stay redacted and survive subsequent put writes across restarts', () => {
  const { dir, file } = tempFile();
  try {
    const first = new IdempotencyStore({ filePath: file });
    first.put('request:one', 'a'.repeat(64), {
      status: 'exited',
      stdout: 'raw-secret-stdout',
      authorization: 'Bearer tok_secret_value',
    });

    const second = new IdempotencyStore({ filePath: file });
    second.put('request:two', 'b'.repeat(64), {
      status: 'exited',
      stdout: 'another-secret-stdout',
    });

    const third = new IdempotencyStore({ filePath: file });
    const hitOne = third.get('request:one', 'a'.repeat(64));
    const hitTwo = third.get('request:two', 'b'.repeat(64));
    assert.equal(hitOne.persisted_redacted, true);
    assert.equal(hitOne.result.stdout, '[REDACTED_CACHED_OUTPUT]');
    assert.equal(hitOne.result.authorization, '[REDACTED]');
    assert.equal(hitTwo.persisted_redacted, true);
    assert.equal(hitTwo.result.stdout, '[REDACTED_CACHED_OUTPUT]');

    const disk = fs.readFileSync(file, 'utf8');
    assert.equal(disk.includes('raw-secret-stdout'), false);
    assert.equal(disk.includes('tok_secret_value'), false);
    assert.equal(disk.includes('another-secret-stdout'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy unredacted entries loaded from disk are re-redacted on subsequent save', () => {
  const { dir, file } = tempFile();
  try {
    const now = 40_000;
    const legacyDigest = '1'.repeat(64);
    const legacyFingerprint = '2'.repeat(64);
    fs.writeFileSync(file, `${JSON.stringify({
      schema: 'commander.idempotency.v1',
      entries: [{
        key_digest: legacyDigest,
        fingerprint: legacyFingerprint,
        created_at_ms: now - 10,
        expires_at_ms: now + 10_000,
        result: {
          status: 'exited',
          stdout: 'legacy-raw-stdout',
          authorization: 'Bearer legacy_tok_12345',
          nested: { password: 'legacy-password' },
          note: 'token=legacy_secret',
        },
      }],
    })}\n`, { mode: 0o600 });

    const store = new IdempotencyStore({ filePath: file, ttlMs: 10_000, now: () => now });
    store.put('request:fresh', '3'.repeat(64), { status: 'exited', stdout: 'fresh-stdout' });

    const raw = fs.readFileSync(file, 'utf8');
    assert.equal(raw.includes('legacy-raw-stdout'), false);
    assert.equal(raw.includes('legacy_tok_12345'), false);
    assert.equal(raw.includes('legacy-password'), false);
    assert.equal(raw.includes('legacy_secret'), false);

    const parsed = JSON.parse(raw);
    const legacyOnDisk = parsed.entries.find((e) => e.key_digest === legacyDigest);
    assert.ok(legacyOnDisk);
    assert.equal(legacyOnDisk.result.stdout, '[REDACTED_CACHED_OUTPUT]');
    assert.equal(legacyOnDisk.result.authorization, '[REDACTED]');
    assert.equal(legacyOnDisk.result.nested.password, '[REDACTED]');
    assert.equal(legacyOnDisk.result.note, '[REDACTED_ASSIGNMENT]');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('expired entries pruned during load are persisted immediately while clean loads do not write', (t) => {
  const { dir, file } = tempFile();
  try {
    const now = 50_000;
    const expiredDigest = '4'.repeat(64);
    const liveDigest = '5'.repeat(64);
    fs.writeFileSync(file, `${JSON.stringify({
      schema: 'commander.idempotency.v1',
      entries: [
        {
          key_digest: expiredDigest,
          fingerprint: 'a'.repeat(64),
          created_at_ms: now - 200,
          expires_at_ms: now - 1,
          result: { status: 'exited', n: 1 },
        },
        {
          key_digest: liveDigest,
          fingerprint: 'b'.repeat(64),
          created_at_ms: now - 50,
          expires_at_ms: now + 5_000,
          result: { status: 'exited', n: 2 },
        },
      ],
    })}\n`, { mode: 0o600 });

    const writeSpy = t.mock.method(fs, 'writeFileSync');
    const renameSpy = t.mock.method(fs, 'renameSync');

    const store = new IdempotencyStore({ filePath: file, ttlMs: 5_000, now: () => now });
    assert.equal(store.size(), 1);
    assert.equal(writeSpy.mock.callCount(), 1);
    assert.equal(renameSpy.mock.callCount(), 1);

    // Persisted file immediately drops the expired entry without waiting for put().
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].key_digest, liveDigest);

    // Reloading the now-clean file performs zero disk writes.
    const cleanReload = new IdempotencyStore({ filePath: file, ttlMs: 5_000, now: () => now });
    assert.equal(cleanReload.size(), 1);
    assert.equal(writeSpy.mock.callCount(), 1);
    assert.equal(renameSpy.mock.callCount(), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in-memory store without filePath accepts and caches cyclic results', () => {
  const store = new IdempotencyStore();
  const cyclic = { status: 'exited', nested: { ok: true } };
  cyclic.self = cyclic;

  const returned = store.put('request:cyclic', 'c'.repeat(64), cyclic);
  assert.equal(returned.status, 'exited');
  assert.equal(returned.self, returned);
  assert.notEqual(returned, cyclic);

  const hit = store.get('request:cyclic', 'c'.repeat(64));
  assert.equal(hit.persisted_redacted, false);
  assert.equal(hit.result.status, 'exited');
  assert.equal(hit.result.nested.ok, true);
  assert.equal(hit.result.self, hit.result);
  assert.notEqual(hit.result, cyclic);
});
