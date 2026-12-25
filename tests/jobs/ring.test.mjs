import assert from 'node:assert/strict';
import test from 'node:test';
import { OutputRing } from '../../packages/jobs/src/index.js';
import { DEFAULT_WINDOW_BYTES, boundWindow, createRunResult, newId } from '../../packages/protocol/src/index.js';

test('ring cursor is absolute and MCP window is bounded', () => {
  const ring = new OutputRing({ maxBytes: 64 * 1024 });
  const payload = 'x'.repeat(20_000);
  ring.append('stdout', payload);
  assert.equal(ring.stdoutCursor, 20_000);
  const win = ring.window('stdout', { maxBytes: DEFAULT_WINDOW_BYTES });
  assert.equal(win.cursor, 20_000);
  assert.ok(Buffer.byteLength(win.window, 'utf8') <= DEFAULT_WINDOW_BYTES);
  assert.equal(win.truncated, true);
  assert.ok(win.blob_ref);
  assert.equal(win.blob_ref.kind, 'sha256');
});

test('ring eviction keeps the tail; cursor does not rewind', () => {
  const ring = new OutputRing({ maxBytes: 100 });
  ring.append('stdout', 'a'.repeat(80));
  ring.append('stdout', 'b'.repeat(80));
  assert.equal(ring.stdoutCursor, 160);
  assert.ok(ring.stdoutString().length <= 100);
  assert.match(ring.stdoutString(), /b/);
  assert.doesNotMatch(ring.stdoutString(), /^a+$/);
});

test('RunResult envelope uses boundWindow and blob refs', () => {
  const address = { device_id: newId('dev'), session_id: newId('ses'), job_id: newId('job') };
  const stdout = 'z'.repeat(12_000);
  const result = createRunResult({
    ...address,
    status: 'exited',
    exit_code: 0,
    stdout,
    stderr: '',
    duration_ms: 1,
    cwd: '/tmp',
    host: 'test',
    pid: 7,
    files_changed: [],
  });
  const bounded = boundWindow(stdout);
  assert.equal(result.stdout, bounded.window);
  assert.equal(result.stdout_cursor, bounded.cursor);
  assert.ok(result.stdout_blob_ref);
  assert.ok(result.stdout.length < stdout.length);
});

test('ring evicts multiple whole chunks and compacts queue head', () => {
  const ring = new OutputRing({ maxBytes: 40 });
  for (let i = 0; i < 100; i += 1) {
    const label = String(i).padStart(4, '0');
    ring.append('stdout', label);
    ring.append('stderr', label.toUpperCase());
  }
  assert.equal(ring.stdoutCursor, 400);
  assert.equal(ring.stderrCursor, 400);
  const expected = Array.from({ length: 10 }, (_, idx) => String(90 + idx).padStart(4, '0')).join('');
  assert.equal(ring.stdoutString(), expected);
  assert.equal(ring.stderrString(), expected);
  // Repeated reads after coalescing return the exact same content.
  assert.equal(ring.stdoutString(), expected);
  assert.equal(ring.combinedString(), expected + expected);
});

test('ring partially trims front chunk and detaches large parent buffer slabs', () => {
  const ring = new OutputRing({ maxBytes: 10 });
  ring.append('stdout', 'abcdefgh');
  ring.append('stdout', 'ijklmn');
  assert.equal(ring.stdoutCursor, 14);
  assert.equal(ring.stdoutString(), 'efghijklmn');

  ring.append('stdout', 'op');
  assert.equal(ring.stdoutCursor, 16);
  assert.equal(ring.stdoutString(), 'ghijklmnop');

  // Verify a small remaining tail from a large slab does not keep the slab pinned.
  const slabRing = new OutputRing({ maxBytes: 1024 });
  const bigChunk = Buffer.alloc(1000, 0x61);
  slabRing.append('stdout', bigChunk);
  slabRing.append('stdout', Buffer.alloc(960, 0x62));
  assert.equal(slabRing.stdoutCursor, 1960);
  const frontChunk = slabRing._stdout.chunks[slabRing._stdout.head];
  assert.equal(frontChunk.length, 64);
  assert.ok(
    frontChunk.buffer.byteLength <= frontChunk.length * 2,
    `expected detached buffer slab, got byteLength=${frontChunk.buffer.byteLength} for length=${frontChunk.length}`,
  );
  assert.equal(slabRing.stdoutString(), 'a'.repeat(64) + 'b'.repeat(960));
});

test('ring decodes multi-byte UTF-8 sequences split across chunks', () => {
  const ring = new OutputRing({ maxBytes: 64 });
  const rocket = Buffer.from('🚀', 'utf8'); // 4 bytes
  const euro = Buffer.from('€', 'utf8'); // 3 bytes
  ring.append('stdout', Buffer.from('hi '));
  for (const byte of rocket) {
    ring.append('stdout', Buffer.from([byte]));
  }
  ring.append('stdout', Buffer.from(' cost '));
  for (const byte of euro) {
    ring.append('stdout', Buffer.from([byte]));
  }
  const text = ring.stdoutString();
  assert.equal(text, 'hi 🚀 cost €');
  assert.ok(!text.includes('\uFFFD'));
  assert.equal(ring.stdoutCursor, Buffer.byteLength('hi 🚀 cost €', 'utf8'));
});

test('ring handles chunks larger than or equal to maxBytes', () => {
  const ring = new OutputRing({ maxBytes: 16 });
  ring.append('stdout', 'prefix');
  const large = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
  ring.append('stdout', large);
  assert.equal(ring.stdoutCursor, 6 + large.length);
  assert.equal(ring.stdoutString(), 'klmnopqrstuvwxyz');
  const win = ring.window('stdout');
  assert.equal(win.cursor, 6 + large.length);
  assert.equal(win.truncated, true);

  // Exact capacity chunk replaces previous content.
  ring.append('stdout', 'ABCDEFGHIJKLMNOP');
  assert.equal(ring.stdoutCursor, 6 + large.length + 16);
  assert.equal(ring.stdoutString(), 'ABCDEFGHIJKLMNOP');
});

test('ring handles maxBytes === 0 without retaining bytes', () => {
  const ring = new OutputRing({ maxBytes: 0 });
  ring.append('stdout', 'hello');
  ring.append('stderr', 'world!');
  assert.equal(ring.stdoutCursor, 5);
  assert.equal(ring.stderrCursor, 6);
  assert.notEqual(ring.lastOutputAt, null);
  assert.equal(ring.stdoutString(), '');
  assert.equal(ring.stderrString(), '');
  const win = ring.window('stdout');
  assert.equal(win.window, '');
  assert.equal(win.cursor, 5);
  assert.equal(win.truncated, true);
});

test('ring streams 20 MiB in 4 KiB chunks in linear time', () => {
  const ring = new OutputRing();
  const chunkBytes = 4096;
  const totalBytes = 20 * 1024 * 1024;
  const chunkCount = totalBytes / chunkBytes;
  const chunk = Buffer.alloc(chunkBytes, 0x78);
  const lastChunk = Buffer.alloc(chunkBytes, 0x79);

  const start = performance.now();
  for (let i = 0; i < chunkCount - 1; i += 1) {
    ring.append('stdout', chunk);
  }
  ring.append('stdout', lastChunk);
  const elapsedMs = performance.now() - start;

  assert.equal(ring.stdoutCursor, totalBytes);
  const out = ring.stdoutString();
  assert.equal(out.length, 1024 * 1024);
  assert.ok(out.endsWith('y'.repeat(chunkBytes)));
  assert.ok(
    elapsedMs < 250,
    `expected 20 MiB streaming to complete in <250ms (O(N)), took ${elapsedMs.toFixed(2)}ms`,
  );
});
