import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { evaluateAssignment, requiredSchemaKeys } from '../../scripts/fleet-assignment.mjs';

const desired = {
  source_sha: 'e96624f9cce958a06ea9bb6fa23d5e8cc3ff0cb0',
  artifact_digest: 'a'.repeat(64),
  native_profile: true,
};

test('schema requires device, desired, observed, state', () => {
  const keys = requiredSchemaKeys();
  assert.deepEqual(keys.sort(), ['desired', 'device_id', 'observed', 'schema_version', 'state'].sort());
});

test('offline host is exception, never success', () => {
  const result = evaluateAssignment({
    schema_version: 'fleet-assignment/v1',
    device_id: 'dev-1',
    desired,
    observed: { source_sha: null, artifact_digest: null, health: 'offline' },
    state: 'exception',
  });
  assert.equal(result.result, 'fail');
  assert.equal(result.promotion_blocked, true);
  assert.ok(result.reasons.includes('offline_is_exception_not_success'));
});

test('native profile digest mismatch is not compatibility success', () => {
  const result = evaluateAssignment({
    schema_version: 'fleet-assignment/v1',
    device_id: 'dev-1',
    desired,
    observed: {
      source_sha: desired.source_sha,
      artifact_digest: 'c'.repeat(64),
      health: 'healthy',
    },
    state: 'activated',
  });
  assert.equal(result.promotion_blocked, true);
  assert.ok(result.reasons.includes('native_profile_digest_mismatch_not_compatibility_success'));
});

test('matching native assignment may promote', () => {
  const result = evaluateAssignment({
    schema_version: 'fleet-assignment/v1',
    device_id: 'dev-1',
    desired,
    observed: {
      source_sha: desired.source_sha,
      artifact_digest: desired.artifact_digest,
      health: 'healthy',
    },
    state: 'verified',
  });
  assert.equal(result.result, 'pass');
  assert.equal(result.promotion_blocked, false);
});
