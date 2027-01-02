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

test('get() and size() perform zero disk writes', () => {
  const { dir, file } = tempFile();
  try {
    const store = new IdempotencyStore({ filePath: file, maxEntries: 8 });
    store.put('request:zero-write', 'a'.repeat(64), { status: 'exited', stdout: 'ok' });

    const origWrite = fs.writeFileSync;
    const origAppend = fs.appendFileSync;
    const origRename = fs.renameSync;
    let writes = 0;
    fs.writeFileSync = (...args) => {
      writes += 1;
      return origWrite.apply(fs, args);
    };
    fs.appendFileSync = (...args) => {
      writes += 1;
      return origAppend.apply(fs, args);
    };
    fs.renameSync = (...args) => {
      writes += 1;
      return origRename.apply(fs, args);
    };
    try {
      assert.equal(store.get('request:zero-write', 'a'.repeat(64)).result.stdout, 'ok');
      assert.equal(store.get('request:missing', 'b'.repeat(64)), null);
      assert.equal(store.size(), 1);
      assert.equal(writes, 0);
    } finally {
      fs.writeFileSync = origWrite;
      fs.appendFileSync = origAppend;
      fs.renameSync = origRename;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('journal appends redacted NDJSON with 0o600 permissions and replays across restart', () => {
  const { dir, file } = tempFile();
  try {
    const fakeAws = ['AKIA', '1234567890ABCDEF'].join('');
    const fakeBearer = ['Bearer', 'tokensecretvalue123456'].join(' ');
    const first = new IdempotencyStore({ filePath: file, maxEntries: 10, compactThreshold: 10 });
    first.put('request:wal-1', '1'.repeat(64), {
      status: 'exited',
      stdout: 'secret-stdout-value',
      stderr: fakeAws,
      authorization: fakeBearer,
      note: 'api_key=mytopsecretkey',
    });
    first.put('request:wal-2', '2'.repeat(64), {
      status: 'exited',
      stdout: 'second-output',
      stderr: '',
    });

    const walPath = `${file}.wal`;
    assert.equal(fs.existsSync(walPath), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(walPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    const walText = fs.readFileSync(walPath, 'utf8');
    const lines = walText.trimEnd().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(walText.includes('secret-stdout-value'), false);
    assert.equal(walText.includes(fakeAws), false);
    assert.equal(walText.includes('tokensecretvalue123456'), false);
    assert.equal(walText.includes('mytopsecretkey'), false);

    const restarted = new IdempotencyStore({ filePath: file, maxEntries: 10, compactThreshold: 10 });
    assert.equal(restarted.size(), 2);
    const hit1 = restarted.get('request:wal-1', '1'.repeat(64));
    assert.equal(hit1.persisted_redacted, true);
    assert.equal(hit1.result.stdout, '[REDACTED_CACHED_OUTPUT]');
    assert.equal(hit1.result.stderr, '[REDACTED_CACHED_OUTPUT]');
    assert.equal(hit1.result.authorization, '[REDACTED]');
    assert.equal(hit1.result.note, '[REDACTED_ASSIGNMENT]');
    assert.throws(() => restarted.get('request:wal-1', 'f'.repeat(64)), IdempotencyConflictError);
    assert.equal(restarted.get('request:wal-2', '2'.repeat(64)).persisted_redacted, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('periodic compaction bounds disk growth and merges snapshot plus journal on restart', () => {
  const { dir, file } = tempFile();
  const walPath = `${file}.wal`;
  try {
    let now = 10_000;
    const store = new IdempotencyStore({
      filePath: file,
      ttlMs: 60_000,
      maxEntries: 4,
      compactThreshold: 4,
      now: () => now,
    });

    for (let i = 0; i < 3; i += 1) {
      now += 1;
      store.put(`request:k${i}`, i.toString(16).padStart(64, '0'), { n: i });
    }
    assert.equal(fs.existsSync(walPath), true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 0);

    // 4th put hits compactThreshold=4 -> compacts into idempotency.json and removes WAL.
    now += 1;
    store.put('request:k3', '3'.padStart(64, '0'), { n: 3 });
    assert.equal(fs.existsSync(walPath), false);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 4);

    // Continuous puts stay strictly bounded by maxEntries and compactThreshold.
    for (let i = 4; i < 14; i += 1) {
      now += 1;
      store.put(`request:k${i}`, i.toString(16).padStart(64, '0'), { n: i });
    }
    // 14 total puts -> compacted at 4, 8, 12; 2 records currently in WAL.
    assert.equal(fs.existsSync(walPath), true);
    assert.equal(fs.readFileSync(walPath, 'utf8').trimEnd().split('\n').length, 2);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 4);

    // Restart replays base snapshot + 2 WAL entries and enforces maxEntries=4.
    const restarted = new IdempotencyStore({
      filePath: file,
      ttlMs: 60_000,
      maxEntries: 4,
      compactThreshold: 4,
      now: () => now,
    });
    assert.equal(restarted.size(), 4);
    assert.equal(restarted.get('request:k9', '9'.padStart(64, '0')), null);
    for (let i = 10; i < 14; i += 1) {
      const hit = restarted.get(`request:k${i}`, i.toString(16).padStart(64, '0'));
      assert.equal(hit.result.n, i);
      assert.equal(hit.persisted_redacted, true);
    }

    // Explicit compact() flushes pending WAL into snapshot and removes WAL.
    restarted.compact();
    assert.equal(fs.existsSync(walPath), false);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('crash truncation and corrupted journal records fail closed on startup', () => {
  const cases = [
    { name: 'truncated mid-JSON without newline', content: '{"schema":"commander.idempotency.v1","key_dig', match: /truncated|malformed/ },
    { name: 'valid JSON missing trailing newline', content: `{"schema":"commander.idempotency.v1","key_digest":"${'a'.repeat(64)}","fingerprint":"${'b'.repeat(64)}","created_at_ms":1,"expires_at_ms":9999999999999,"result":{}}`, match: /truncated/ },
    { name: 'malformed JSON line', content: '{bad json}\n', match: /malformed/ },
    { name: 'blank line in journal', content: '\n', match: /malformed/ },
    { name: 'invalid journal schema', content: `{"schema":"wrong.v1","key_digest":"${'a'.repeat(64)}","fingerprint":"${'b'.repeat(64)}","created_at_ms":1,"expires_at_ms":9999999999999,"result":{}}\n`, match: /schema is invalid/ },
    { name: 'invalid journal digest', content: `{"schema":"commander.idempotency.v1","key_digest":"not-hex","fingerprint":"${'b'.repeat(64)}","created_at_ms":1,"expires_at_ms":9999999999999,"result":{}}\n`, match: /entry is invalid/ },
    { name: 'non-finite journal timestamp', content: `{"schema":"commander.idempotency.v1","key_digest":"${'a'.repeat(64)}","fingerprint":"${'b'.repeat(64)}","created_at_ms":null,"expires_at_ms":9999999999999,"result":{}}\n`, match: /entry is invalid/ },
  ];

  for (const tc of cases) {
    const { dir, file } = tempFile();
    try {
      fs.writeFileSync(`${file}.wal`, tc.content, 'utf8');
      assert.throws(() => new IdempotencyStore({ filePath: file }), tc.match, tc.name);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('uncompacted put() writes O(S) bytes instead of rewriting the entire snapshot', () => {
  const { dir, file } = tempFile();
  try {
    const store = new IdempotencyStore({ filePath: file, maxEntries: 64, compactThreshold: 64 });
    const payload = { status: 'exited', stdout: 'output', meta: { note: 'steady-state' } };
    for (let i = 0; i < 64; i += 1) {
      store.put(`request:fill-${i}`, i.toString(16).padStart(64, '0'), payload);
    }
    // 64th put just compacted all 64 entries into idempotency.json.
    const snapshotBytes = fs.statSync(file).size;
    assert.ok(snapshotBytes > 8_000, `expected full snapshot > 8KB, got ${snapshotBytes}`);

    // Note: Node's fs.appendFileSync delegates to fs.writeFileSync, so wrapping
    // writeFileSync alone captures every synchronous write/append exactly once.
    let bytesWritten = 0;
    let writeCalls = 0;
    const origWrite = fs.writeFileSync;
    fs.writeFileSync = (p, data, opts) => {
      bytesWritten += Buffer.byteLength(data);
      writeCalls += 1;
      return origWrite.call(fs, p, data, opts);
    };
    try {
      store.put('request:steady-1', 'f'.repeat(64), payload);
    } finally {
      fs.writeFileSync = origWrite;
    }

    assert.equal(writeCalls, 1);
    assert.ok(bytesWritten > 0 && bytesWritten < snapshotBytes / 10, `expected single WAL line << snapshot (${bytesWritten} vs ${snapshotBytes})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('crash window with both compacted snapshot and stale journal replays safely', () => {
  const { dir, file } = tempFile();
  const walPath = `${file}.wal`;
  try {
    let now = 50_000;
    const store = new IdempotencyStore({ filePath: file, maxEntries: 3, compactThreshold: 10, now: () => now });
    for (let i = 0; i < 4; i += 1) {
      now += 1;
      store.put(`request:w${i}`, i.toString(16).padStart(64, '0'), { n: i });
    }
    const staleWal = fs.readFileSync(walPath, 'utf8');
    store.compact();
    assert.equal(fs.existsSync(walPath), false);
    // Simulate a crash after snapshot rename but before WAL unlink.
    fs.writeFileSync(walPath, staleWal, { mode: 0o600 });

    const restarted = new IdempotencyStore({ filePath: file, maxEntries: 3, compactThreshold: 10, now: () => now });
    assert.equal(restarted.size(), 3);
    assert.equal(restarted.get('request:w0', '0'.padStart(64, '0')), null);
    for (let i = 1; i < 4; i += 1) {
      assert.equal(restarted.get(`request:w${i}`, i.toString(16).padStart(64, '0')).result.n, i);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('put and compaction reuse cached redacted snapshots without re-redacting existing entries', () => {
  const { dir, file } = tempFile();
  try {
    let now = 20_000;
    const store = new IdempotencyStore({ filePath: file, ttlMs: 1_000, maxEntries: 2, compactThreshold: 2, now: () => now });
    store.put('request:first', 'a'.repeat(64), { status: 'exited', stdout: 'first-out', token: 'secret-1' });

    // Wrap the existing entry's canonical result in a trap so any re-read during
    // subsequent put() or compaction calls would fail the test.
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

    now += 1;
    // 2nd put hits compactThreshold=2 and compacts using cached persisted_result.
    store.put('request:second', 'b'.repeat(64), { status: 'exited', stdout: 'second-out', password: 'secret-2' });
    assert.equal(existingResultReads, 0);

    now += 1;
    store.put('request:third', 'c'.repeat(64), { status: 'exited', stdout: 'third-out' });
    assert.equal(existingResultReads, 0);
    assert.equal(store.size(), 2);

    const disk = fs.readFileSync(file, 'utf8') + (fs.existsSync(`${file}.wal`) ? fs.readFileSync(`${file}.wal`, 'utf8') : '');
    assert.equal(disk.includes('secret-1'), false);
    assert.equal(disk.includes('secret-2'), false);
    assert.equal(disk.includes('second-out'), false);
    assert.equal(disk.includes('third-out'), false);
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

    const disk = fs.readFileSync(file, 'utf8') + (fs.existsSync(`${file}.wal`) ? fs.readFileSync(`${file}.wal`, 'utf8') : '');
    assert.equal(disk.includes('raw-secret-stdout'), false);
    assert.equal(disk.includes('tok_secret_value'), false);
    assert.equal(disk.includes('another-secret-stdout'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy unredacted entries loaded from disk are re-redacted on subsequent compaction', () => {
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
    store.compact();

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

test('putAsync returns undefined, clones once, updates memory synchronously, and replays across restart', async () => {
  const { dir, file } = tempFile();
  try {
    const store = new IdempotencyStore({ filePath: file, maxEntries: 8, compactThreshold: 8 });
    const origClone = globalThis.structuredClone;
    let cloneCalls = 0;
    globalThis.structuredClone = (...args) => {
      cloneCalls += 1;
      return origClone(...args);
    };
    let putPromise;
    try {
      putPromise = store.putAsync('request:async-1', 'a'.repeat(64), {
        status: 'exited',
        stdout: 'secret-async-stdout',
        authorization: 'Bearer async_secret_token_1234',
      });
      // Immediately visible in memory before disk I/O settles.
      const immediateHit = store.get('request:async-1', 'a'.repeat(64));
      assert.equal(immediateHit.result.stdout, 'secret-async-stdout');
      assert.equal(immediateHit.persisted_redacted, false);
      assert.throws(() => store.get('request:async-1', 'b'.repeat(64)), IdempotencyConflictError);
      // 1 clone in putAsync + 1 clone in get() above.
      assert.equal(cloneCalls, 2);
      const returned = await putPromise;
      assert.equal(returned, undefined);
      assert.equal(cloneCalls, 2);
    } finally {
      globalThis.structuredClone = origClone;
    }

    const walText = fs.readFileSync(`${file}.wal`, 'utf8');
    assert.equal(walText.includes('secret-async-stdout'), false);
    assert.equal(walText.includes('async_secret_token_1234'), false);

    const restarted = new IdempotencyStore({ filePath: file, maxEntries: 8, compactThreshold: 8 });
    const hit = restarted.get('request:async-1', 'a'.repeat(64));
    assert.equal(hit.persisted_redacted, true);
    assert.equal(hit.result.stdout, '[REDACTED_CACHED_OUTPUT]');
    assert.equal(hit.result.authorization, '[REDACTED]');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent putAsync calls serialize WAL writes in strict FIFO order and flush waits for completion', async () => {
  const { dir, file } = tempFile();
  try {
    const store = new IdempotencyStore({ filePath: file, maxEntries: 16, compactThreshold: 16 });
    const origAppend = fs.promises.appendFile;
    let activeAppends = 0;
    let maxConcurrentAppends = 0;
    const writtenOrder = [];
    let callIndex = 0;
    fs.promises.appendFile = async (p, data, opts) => {
      const idx = callIndex;
      callIndex += 1;
      activeAppends += 1;
      if (activeAppends > maxConcurrentAppends) maxConcurrentAppends = activeAppends;
      // Delay earlier calls longer than later calls to verify strict serialization.
      await new Promise((resolve) => setTimeout(resolve, idx === 0 ? 25 : 2));
      const parsed = JSON.parse(String(data).trim());
      writtenOrder.push(parsed.result.seq);
      try {
        return await origAppend.call(fs.promises, p, data, opts);
      } finally {
        activeAppends -= 1;
      }
    };
    try {
      const promises = [];
      for (let i = 0; i < 6; i += 1) {
        promises.push(store.putAsync(`request:fifo-${i}`, i.toString(16).padStart(64, '0'), { seq: i }));
      }
      await store.flush();
      await Promise.all(promises);
    } finally {
      fs.promises.appendFile = origAppend;
    }

    assert.equal(maxConcurrentAppends, 1);
    assert.deepEqual(writtenOrder, [0, 1, 2, 3, 4, 5]);
    const walLines = fs.readFileSync(`${file}.wal`, 'utf8').trimEnd().split('\n');
    assert.equal(walLines.length, 6);
    assert.deepEqual(
      walLines.map((line) => JSON.parse(line).result.seq),
      [0, 1, 2, 3, 4, 5]
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('putAsync rolls back in-memory state on append failure without poisoning subsequent queued writes', async () => {
  const { dir, file } = tempFile();
  try {
    const store = new IdempotencyStore({ filePath: file, maxEntries: 2, compactThreshold: 10 });
    await store.putAsync('request:ok-1', '1'.repeat(64), { n: 1 });
    await store.putAsync('request:ok-2', '2'.repeat(64), { n: 2 });

    const origAppend = fs.promises.appendFile;
    let failNext = true;
    fs.promises.appendFile = async (...args) => {
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return origAppend.apply(fs.promises, args);
    };
    try {
      await assert.rejects(
        () => store.putAsync('request:fail-3', '3'.repeat(64), { n: 3 }),
        /disk full/
      );
      // Failed entry is rolled back and evicted entry is restored.
      assert.equal(store.get('request:fail-3', '3'.repeat(64)), null);
      assert.equal(store.get('request:ok-1', '1'.repeat(64)).result.n, 1);
      assert.equal(store.get('request:ok-2', '2'.repeat(64)).result.n, 2);

      // Subsequent write succeeds cleanly.
      await store.putAsync('request:ok-4', '4'.repeat(64), { n: 4 });
      assert.equal(store.get('request:ok-4', '4'.repeat(64)).result.n, 4);
    } finally {
      fs.promises.appendFile = origAppend;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('putAsync and compactAsync execute zero sync fs calls across steady-state and compaction boundaries', async () => {
  const { dir, file } = tempFile();
  const walPath = `${file}.wal`;
  try {
    const store = new IdempotencyStore({ filePath: file, maxEntries: 4, compactThreshold: 4 });

    const syncMethods = ['mkdirSync', 'writeFileSync', 'appendFileSync', 'renameSync', 'rmSync', 'existsSync'];
    const originals = Object.fromEntries(syncMethods.map((m) => [m, fs[m]]));
    const syncCalls = [];
    for (const method of syncMethods) {
      fs[method] = (...args) => {
        syncCalls.push(`${method}(${String(args[0])})`);
        return originals[method].apply(fs, args);
      };
    }
    try {
      for (let i = 0; i < 6; i += 1) {
        await store.putAsync(`request:nosync-${i}`, i.toString(16).padStart(64, '0'), {
          status: 'exited',
          stdout: `out-${i}`,
        });
      }
      // 4th put compacted automatically; 5th and 6th are in WAL.
      await store.compactAsync();
    } finally {
      for (const method of syncMethods) {
        fs[method] = originals[method];
      }
    }

    assert.deepEqual(syncCalls, []);
    assert.equal(fs.existsSync(walPath), false);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(parsed.entries.length, 4);

    const restarted = new IdempotencyStore({ filePath: file, maxEntries: 4, compactThreshold: 4 });
    assert.equal(restarted.size(), 4);
    assert.equal(restarted.get('request:nosync-1', '1'.padStart(64, '0')), null);
    for (let i = 2; i < 6; i += 1) {
      const hit = restarted.get(`request:nosync-${i}`, i.toString(16).padStart(64, '0'));
      assert.equal(hit.persisted_redacted, true);
      assert.equal(hit.result.stdout, '[REDACTED_CACHED_OUTPUT]');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('steady-state get and putAsync perform O(1) eviction with zero full-map scans and handle non-monotonic clocks', async () => {
  let now = 100_000;
  const store = new IdempotencyStore({ ttlMs: 60_000, maxEntries: 8, now: () => now });
  for (let i = 0; i < 8; i += 1) {
    now += 1;
    await store.putAsync(`request:fill-${i}`, i.toString(16).padStart(64, '0'), { n: i });
  }

  let mapIterCalls = 0;
  const origIter = store.entries[Symbol.iterator].bind(store.entries);
  const origValues = store.entries.values.bind(store.entries);
  const origEntries = store.entries.entries.bind(store.entries);
  store.entries[Symbol.iterator] = () => {
    mapIterCalls += 1;
    return origIter();
  };
  store.entries.values = () => {
    mapIterCalls += 1;
    return origValues();
  };
  store.entries.entries = () => {
    mapIterCalls += 1;
    return origEntries();
  };
  try {
    for (let i = 8; i < 24; i += 1) {
      now += 1;
      const fp = i.toString(16).padStart(64, '0');
      assert.equal(store.get(`request:fill-${i}`, fp), null);
      await store.putAsync(`request:fill-${i}`, fp, { n: i });
      assert.equal(store.get(`request:fill-${i}`, fp).result.n, i);
    }
    assert.equal(mapIterCalls, 0);
  } finally {
    delete store.entries[Symbol.iterator];
    delete store.entries.values;
    delete store.entries.entries;
  }

  assert.equal(store.size(), 8);
  assert.equal(store.get('request:fill-15', (15).toString(16).padStart(64, '0')), null);
  assert.equal(store.get('request:fill-16', (16).toString(16).padStart(64, '0')).result.n, 16);

  // Non-monotonic clock step backwards still evicts the oldest created_at_ms entry.
  now = 50_000;
  await store.putAsync('request:backdated', 'e'.repeat(64), { n: -1 });
  // Backdated entry has the smallest created_at_ms (50_000), so it is immediately evicted at maxEntries=8.
  assert.equal(store.get('request:backdated', 'e'.repeat(64)), null);
  assert.equal(store.size(), 8);
});
