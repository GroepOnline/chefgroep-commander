import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_WINDOW_BYTES,
  PROTOCOL_ID,
  ProtocolError,
  SCHEMA_VERSION,
  blobRefFor,
  boundWindow,
  createDevice,
  createJob,
  createRunRequest,
  createRunResult,
  createScreenshotResult,
  createSession,
  decodeRunResult,
  decodeScreenshotResult,
  encodeRunResult,
  newId,
  resultAddress,
} from '../../packages/protocol/src/index.js';

function ids() {
  return {
    device_id: newId('dev'),
    session_id: newId('ses'),
    job_id: newId('job'),
  };
}

test('Device / Session / Job / RunRequest factories', () => {
  const device_id = newId('dev');
  const session_id = newId('ses');
  const job_id = newId('job');
  const device = createDevice({ device_id, hostname: 'az-01', os: 'linux' });
  assert.equal(device.protocol, PROTOCOL_ID);
  assert.equal(device.schema_version, SCHEMA_VERSION);
  const session = createSession({
    device_id,
    session_id,
    cwd: '/srv/chef',
    env_keys: ['PATH', 'HOME'],
    owner: 'test',
  });
  assert.deepEqual(session.env_keys, ['PATH', 'HOME']);
  assert.throws(
    () => createSession({ device_id, session_id, env_overlay: { SECRET: 'nope' } }),
    ProtocolError,
  );
  const job = createJob({ device_id, session_id, job_id, pid: 4242, state: 'running' });
  assert.equal(job.pid, 4242);
  const req = createRunRequest({
    device_id,
    session_id,
    command: 'printf hello',
    wait: 'exit',
  });
  assert.equal(req.job_id, null);
  assert.equal(req.command, 'printf hello');
});

test('RunResult envelope includes snapshot_id, audit_id and address', () => {
  const address = ids();
  const result = createRunResult({
    ...address,
    status: 'exited',
    exit_code: 0,
    stdout: 'hello',
    stderr: '',
    duration_ms: 12,
    cwd: '/tmp',
    host: 'az-01',
    pid: 99,
    files_changed: [],
    snapshot_id: 'snap_test',
    audit_id: 'aud_test',
  });
  assert.equal(result.stdout, 'hello');
  assert.equal(result.stdout_cursor, 5);
  assert.equal(result.stdout_blob_ref, null);
  assert.equal(result.snapshot_id, 'snap_test');
  assert.equal(result.audit_id, 'aud_test');
  assert.equal(result.pid, 99);
  assert.equal(resultAddress(result), `${address.device_id}/${address.session_id}/${address.job_id}`);
  const encoded = encodeRunResult(result);
  assert.equal(decodeRunResult(encoded).job_id, address.job_id);
});

test('bounded windows attach blob refs instead of repeating overflow', () => {
  const address = ids();
  const big = 'x'.repeat(DEFAULT_WINDOW_BYTES + 50);
  const result = createRunResult({
    ...address,
    status: 'exited',
    stdout: big,
    stderr: '',
    pid: null,
  });
  assert.equal(result.stdout.length, DEFAULT_WINDOW_BYTES);
  assert.equal(result.stdout_cursor, big.length);
  assert.equal(result.stdout_blob_ref.bytes, big.length);
  assert.equal(result.stdout_blob_ref.kind, 'sha256');
  assert.equal(result.stdout_blob_ref.sha256, blobRefFor(big).sha256);
  assert.notEqual(result.stdout, big);
});

test('boundWindow cursor is the full byte length', () => {
  const text = 'café';
  const bounded = boundWindow(text, { maxBytes: 3, prefer: 'tail' });
  assert.equal(bounded.cursor, Buffer.byteLength(text, 'utf8'));
  assert.equal(bounded.truncated, true);
});

test('RunResult rejects PID-only identity', () => {
  assert.throws(
    () =>
      createRunResult({
        device_id: '12',
        session_id: newId('ses'),
        job_id: newId('job'),
        status: 'exited',
      }),
    /PID-shaped/,
  );
});

function screenshotInput(overrides = {}) {
  const sha256 = 'a'.repeat(64);
  return {
    device_id: newId('dev'),
    mime_type: 'image/png',
    bytes: 12,
    sha256,
    backend: 'xdg-desktop-portal',
    captured_at: '2026-08-28T07:00:00.000Z',
    expires_at: '2026-08-28T07:15:00.000Z',
    file_ref: { kind: 'local-path', path: '/tmp/shot.png', expires_at: '2026-08-28T07:15:00.000Z' },
    blob_ref: { kind: 'sha256', id: `sha256:${sha256}`, sha256, bytes: 12 },
    image_included: true,
    ...overrides,
  };
}

test('ScreenshotResult factory round-trips protocol identity without session, job, or audit', () => {
  const result = createScreenshotResult(screenshotInput());
  assert.equal(result.protocol, PROTOCOL_ID);
  assert.equal(result.schema_version, SCHEMA_VERSION);
  assert.equal(result.image_included, true);
  assert.equal(result.image_omit_reason, undefined);
  assert.equal(result.session_id, undefined);
  assert.equal(result.job_id, undefined);
  assert.equal(result.audit_id, undefined);
  const decoded = decodeScreenshotResult(JSON.stringify(result));
  assert.equal(decoded.sha256, result.sha256);
  assert.equal(decoded.file_ref.kind, 'local-path');
});

test('ScreenshotResult decode rejects job_id and audit_id extras', () => {
  const withJob = createScreenshotResult(screenshotInput());
  withJob.job_id = newId('job');
  assert.throws(() => decodeScreenshotResult(withJob), /unexpected job_id/);
  const withAudit = createScreenshotResult(screenshotInput());
  withAudit.audit_id = 'aud_test';
  assert.throws(() => decodeScreenshotResult(withAudit), /unexpected audit_id/);
});

test('ScreenshotResult decode rejects missing schema_version', () => {
  const raw = createScreenshotResult(screenshotInput());
  delete raw.schema_version;
  assert.throws(() => decodeScreenshotResult(raw), ProtocolError);
});
