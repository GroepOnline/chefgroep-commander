import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  PROTOCOL_ID,
  RUN_RESULT_REQUIRED,
  SCHEMA_VERSION,
  SCREENSHOT_RESULT_REQUIRED,
  createRunResult,
  createScreenshotResult,
  newId,
} from '../../packages/protocol/src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCHEMA = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'packages/protocol/schema/v1.json'), 'utf8'),
);

test('schema v1 metadata matches runtime constants', () => {
  assert.equal(SCHEMA.protocol, PROTOCOL_ID);
  assert.equal(SCHEMA.schema_version, SCHEMA_VERSION);
  assert.equal(SCHEMA.$defs.RunResult.properties.protocol.const, PROTOCOL_ID);
});

test('encoded RunResult covers every schema-required field and no extras', () => {
  const result = createRunResult({
    device_id: newId('dev'),
    session_id: newId('ses'),
    job_id: newId('job'),
    status: 'exited',
    exit_code: 0,
    stdout: 'ok',
    host: 'test',
    cwd: '/tmp',
    pid: 7,
    snapshot_id: 'snap_x',
    audit_id: 'aud_x',
  });
  const required = SCHEMA.$defs.RunResult.required;
  assert.deepEqual([...required].sort(), [...RUN_RESULT_REQUIRED].sort());
  for (const key of required) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, key), `missing ${key}`);
  }
  if (SCHEMA.$defs.RunResult.additionalProperties === false) {
    const allowed = new Set(Object.keys(SCHEMA.$defs.RunResult.properties));
    for (const key of Object.keys(result)) {
      assert.equal(allowed.has(key), true, `unexpected ${key}`);
    }
  }
});

test('RunResult required keys include address plus audit_id; ScreenshotResult does not', () => {
  for (const key of ['device_id', 'session_id', 'job_id', 'audit_id']) {
    assert.equal(RUN_RESULT_REQUIRED.includes(key), true, `RunResult missing required ${key}`);
    assert.equal(
      SCREENSHOT_RESULT_REQUIRED.includes(key),
      key === 'device_id',
      `ScreenshotResult must not require ${key} except device_id`,
    );
  }
});

test('encoded ScreenshotResult covers every schema-required field and no extras', () => {
  const sha256 = 'b'.repeat(64);
  const result = createScreenshotResult({
    device_id: newId('dev'),
    mime_type: 'image/png',
    bytes: 8,
    sha256,
    backend: 'x11',
    captured_at: '2026-08-28T08:00:00.000Z',
    expires_at: '2026-08-28T08:15:00.000Z',
    file_ref: { kind: 'local-path', path: '/tmp/x.png', expires_at: '2026-08-28T08:15:00.000Z' },
    blob_ref: { kind: 'sha256', id: `sha256:${sha256}`, sha256, bytes: 8 },
    image_included: false,
    image_omit_reason: 'caller_declined',
  });
  const required = SCHEMA.$defs.ScreenshotResult.required;
  assert.deepEqual([...required].sort(), [...SCREENSHOT_RESULT_REQUIRED].sort());
  for (const key of required) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, key), `missing ${key}`);
  }
  const allowed = new Set(Object.keys(SCHEMA.$defs.ScreenshotResult.properties));
  for (const key of Object.keys(result)) {
    assert.equal(allowed.has(key), true, `unexpected ${key}`);
  }
});

test('Address / AuditEvent / Session defs exist', () => {
  for (const name of ['Address', 'Device', 'Session', 'Job', 'RunRequest', 'RunResult', 'ScreenshotResult', 'FileRef', 'AuditEvent', 'BlobRef', 'RequestIdentity', 'ExecutionIdentityEnvelope']) {
    assert.equal(typeof SCHEMA.$defs[name], 'object', name);
  }
  assert.match(SCHEMA.$defs.AuditEvent.description, /No stdout/);
  assert.match(SCHEMA.$defs.Session.properties.env_keys.description, /Never values/);
  assert.match(SCHEMA.$defs.Job.properties.pid.description, /Never a cross-device route key/);
});


test('AuditEvent schema documents optional execution provenance fields', () => {
  const audit = SCHEMA.$defs.AuditEvent;
  for (const key of [
    'adapter', 'correlation_id', 'intent', 'repo', 'cwd',
    'duration_ms', 'command_sha256', 'capabilities',
  ]) {
    assert.ok(audit.properties[key], `missing AuditEvent property ${key}`);
  }
  assert.equal(audit.properties.command_sha256.pattern, '^[0-9a-f]{64}$');
  assert.equal(audit.properties.capabilities.type, 'array');
});


test('ExecutionIdentityEnvelope schema forbids credential material and records policy context', () => {
  const identity = SCHEMA.$defs.ExecutionIdentityEnvelope;
  assert.equal(identity.additionalProperties, false);
  assert.deepEqual(identity.required, [
    'schema_version', 'principal', 'authentication', 'scope', 'authorization', 'credential', 'request',
  ]);
  const credential = SCHEMA.$defs.ExecutionCredentialMetadata;
  assert.equal(credential.additionalProperties, false);
  for (const secretKey of ['token', 'value', 'password', 'api_key', 'authorization']) {
    assert.equal(credential.properties[secretKey], undefined);
  }
  assert.deepEqual(SCHEMA.$defs.ExecutionAuthorization.properties.decision.enum, ['allow', 'deny']);
  assert.deepEqual(
    SCHEMA.$defs.ExecutionAuthentication.properties.plane.enum,
    ['public', 'internal', 'machine', 'local', 'external'],
  );
});
