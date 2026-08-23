import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  PROTOCOL_ID,
  RUN_RESULT_REQUIRED,
  SCHEMA_VERSION,
  createRunResult,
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

test('Address / AuditEvent / Session defs exist', () => {
  for (const name of ['Address', 'Device', 'Session', 'Job', 'RunRequest', 'RunResult', 'AuditEvent', 'BlobRef']) {
    assert.equal(typeof SCHEMA.$defs[name], 'object', name);
  }
  assert.match(SCHEMA.$defs.AuditEvent.description, /No stdout/);
  assert.match(SCHEMA.$defs.Session.properties.env_keys.description, /Never values/);
  assert.match(SCHEMA.$defs.Job.properties.pid.description, /Never a cross-device route key/);
});
