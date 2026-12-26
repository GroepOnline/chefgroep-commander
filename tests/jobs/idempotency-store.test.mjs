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
