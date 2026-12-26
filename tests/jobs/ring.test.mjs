import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_RING_BYTES, OutputRing } from '../../packages/jobs/src/index.js';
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

test('ring wrap-around writes retain exact tail across multiple rotations', () => {
  const ring = new OutputRing({ maxBytes: 16 });
  const stdoutChunks = ['01234567', '89abcdef', 'GHIJKL', 'MNOPQR', 'STUV'];
  let stdoutFull = '';
  for (const chunk of stdoutChunks) {
    ring.append('stdout', chunk);
    stdoutFull += chunk;
  }
  const stderrChunks = ['alpha-', 'beta-', 'gamma-', 'delta-'];
  let stderrFull = '';
  for (const chunk of stderrChunks) {
    ring.append('stderr', chunk);
    stderrFull += chunk;
  }

  assert.equal(ring.stdoutCursor, Buffer.byteLength(stdoutFull, 'utf8'));
  assert.equal(ring.stderrCursor, Buffer.byteLength(stderrFull, 'utf8'));
  assert.equal(ring.stdoutString(), stdoutFull.slice(-16));
  assert.equal(ring.stderrString(), stderrFull.slice(-16));
  assert.equal(ring.combinedString(), stdoutFull.slice(-16) + stderrFull.slice(-16));
  assert.ok(ring.lastOutputAt !== null);

  const win = ring.window('stdout', { maxBytes: 100 });
  assert.equal(win.window, stdoutFull.slice(-16));
  assert.equal(win.cursor, Buffer.byteLength(stdoutFull, 'utf8'));
  assert.equal(win.truncated, true);
});

test('ring preserves multi-byte UTF-8 characters split across wrap boundaries', () => {
  const ring = new OutputRing({ maxBytes: 16 });
  // Fill 14 bytes (head=0, len=14).
  ring.append('stdout', '0123456789abcd');
  // Append 4-byte emoji '🚀' (F0 9F 9A 80): writes 2 bytes at [14..16] and wraps 2 bytes to [0..2].
  ring.append('stdout', '🚀');
  assert.equal(ring.stdoutCursor, 18);
  assert.equal(ring.stdoutString(), '23456789abcd🚀');

  // Also test 2-byte ('é') and 3-byte ('中') UTF-8 characters wrapping across the boundary.
  const ring2 = new OutputRing({ maxBytes: 10 });
  ring2.append('stdout', '123456789'); // 9 bytes
  ring2.append('stdout', 'é中'); // 2 + 3 = 5 bytes; wraps 'é' across [9] and [0]
  assert.equal(ring2.stdoutCursor, 14);
  assert.equal(ring2.stdoutString(), '56789é中');
});

test('ring handles chunks larger than maxBytes', () => {
  const ring = new OutputRing({ maxBytes: 10 });
  ring.append('stdout', 'seed');
  ring.append('stdout', '0123456789abcdefghij');
  assert.equal(ring.stdoutCursor, 24);
  assert.equal(ring.stdoutString(), 'abcdefghij');

  // Chunk exactly equal to maxBytes.
  ring.append('stdout', 'ABCDEFGHIJ');
  assert.equal(ring.stdoutCursor, 34);
  assert.equal(ring.stdoutString(), 'ABCDEFGHIJ');
});

test('ring handles maxBytes === 0 without retaining bytes', () => {
  const ring = new OutputRing({ maxBytes: 0 });
  assert.equal(ring.lastOutputAt, null);
  ring.append('stdout', 'hello');
  ring.append('stderr', 'world!');
  assert.equal(ring.stdoutCursor, 5);
  assert.equal(ring.stderrCursor, 6);
  assert.equal(ring.stdoutString(), '');
  assert.equal(ring.stderrString(), '');
  assert.equal(ring.combinedString(), '');
  assert.ok(typeof ring.lastOutputAt === 'number');

  const win = ring.window('stdout');
  assert.equal(win.window, '');
  assert.equal(win.cursor, 5);
  assert.equal(win.truncated, true);
});

test('ring grows backing storage lazily for small writes', () => {
  const ring = new OutputRing();
  ring.append('stdout', 'small output');
  assert.equal(ring.stdoutCursor, 12);
  assert.equal(ring.stdoutString(), 'small output');
  assert.ok(ring._stdout.buf.length < DEFAULT_RING_BYTES);
  assert.equal(ring._stderr.buf.length, 0);
});

test('ring streams 20 MiB in 4 KiB chunks without reallocating backing buffer', () => {
  const ring = new OutputRing();
  const chunkSize = 4 * 1024;
  const totalBytes = 20 * 1024 * 1024;
  const chunks = totalBytes / chunkSize;
  const chunksToFill = DEFAULT_RING_BYTES / chunkSize;
  const chunk = Buffer.alloc(chunkSize, 0x78); // 'x'
  let backingAfterFill = null;

  for (let i = 0; i < chunks; i++) {
    chunk[0] = 0x61 + (i % 26); // 'a'..'z'
    ring.append('stdout', chunk);
    if (i + 1 === chunksToFill) {
      backingAfterFill = ring._stdout.buf;
    }
  }

  assert.equal(ring.stdoutCursor, totalBytes);
  const text = ring.stdoutString();
  assert.equal(text.length, DEFAULT_RING_BYTES);
  const firstRetainedChunk = chunks - chunksToFill;
  assert.equal(text.charCodeAt(0), 0x61 + (firstRetainedChunk % 26));
  assert.equal(ring._stdout.buf.length, DEFAULT_RING_BYTES);
  assert.equal(
    ring._stdout.buf,
    backingAfterFill,
    'backing buffer should be reused in place without per-chunk reallocation',
  );
});
