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
