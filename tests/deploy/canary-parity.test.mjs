import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { runCanaryParity } from '../../scripts/canary-parity.mjs';

const SHA = 'e96624f9cce958a06ea9bb6fa23d5e8cc3ff0cb0';
const DIGEST = 'a'.repeat(64);
const ROLLBACK_SHA = '604e448fd0107563de87e3f932407bbb4c688c55';
const ROLLBACK_DIGEST = 'b'.repeat(64);
const baseArgs = [
  '--release-sha', SHA,
  '--artifact-digest', DIGEST,
  '--rollback-sha', ROLLBACK_SHA,
  '--rollback-digest', ROLLBACK_DIGEST,
];

test('canary parity schema exists and names identity fields', () => {
  const schema = JSON.parse(fs.readFileSync('docs/canary-parity.schema.json', 'utf8'));
  assert.equal(schema.properties.schema_version.const, 'canary-parity/v1');
  assert.ok(schema.required.includes('release'));
  assert.ok(schema.required.includes('rollback'));
  assert.equal(schema.properties.vendor_service_mutated.const, false);
});

test('passing canary schema requires non-null collector launcher provenance', () => {
  const schema = JSON.parse(fs.readFileSync('docs/canary-parity.schema.json', 'utf8'));
  const passRule = schema.allOf?.find(
    (rule) => rule.if?.properties?.result?.const === 'pass'
  );
  assert.ok(passRule, 'pass-specific schema rule must exist');
  assert.ok(passRule.then.required.includes('collector'));
  assert.equal(
    passRule.then.properties.collector.properties.stdio_launcher.type,
    'object'
  );
});

test('identity-only preflight fails closed without behavioral evidence', () => {
  const result = runCanaryParity(baseArgs, { COMMANDER_HOST: '127.0.0.1' });
  assert.equal(result.status, 2);
  assert.equal(result.artifact.result, 'fail');
  assert.ok(result.artifact.fail_reasons.includes('behavioral_evidence_missing'));
  assert.equal(result.artifact.vendor_service_mutated, false);
  assert.equal(result.artifact.vendor_service_state, 'unknown');
  assert.ok(result.artifact.contract_actions.every((action) => action.result === 'skipped'));
  assert.equal(result.artifact.release.source_sha, SHA);
  assert.equal(result.artifact.rollback.source_sha, ROLLBACK_SHA);
});

test('missing identities fail closed', () => {
  const result = runCanaryParity(['--release-sha', SHA], {});
  assert.equal(result.status, 2);
  assert.equal(result.artifact.result, 'fail');
  assert.ok(result.artifact.fail_reasons.includes('missing_or_invalid_artifact_digest'));
  assert.ok(result.artifact.fail_reasons.includes('missing_or_invalid_rollback_sha'));
});

test('vendor mutating flags fail closed', () => {
  const result = runCanaryParity([...baseArgs, '--stop-vendor'], { COMMANDER_HOST: '127.0.0.1' });
  assert.equal(result.status, 2);
  assert.ok(result.artifact.fail_reasons.includes('vendor_mutating_step_rejected'));
});

test('non-loopback COMMANDER_HOST fails closed', () => {
  const result = runCanaryParity(baseArgs, { COMMANDER_HOST: '0.0.0.0' });
  assert.equal(result.status, 2);
  assert.ok(result.artifact.fail_reasons.includes('commander_host_not_loopback'));
});

test('forbidden ignore classes fail closed', () => {
  const result = runCanaryParity([...baseArgs, '--ignore', 'secrets'], { COMMANDER_HOST: '127.0.0.1' });
  assert.equal(result.status, 2);
  assert.ok(result.artifact.fail_reasons.some((reason) => reason.includes('secrets')));
});

test('CLI writes redacted JSON and exits 2 on failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canary-parity-'));
  const out = path.join(dir, 'artifact.json');
  try {
    const spawned = spawnSync(process.execPath, ['scripts/canary-parity.mjs', '--out', out], {
      encoding: 'utf8',
      env: { ...process.env, COMMANDER_HOST: '10.0.0.1' },
    });
    assert.equal(spawned.status, 2);
    const artifact = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(artifact.result, 'fail');
    assert.doesNotMatch(JSON.stringify(artifact), /ghp_[A-Za-z0-9]+/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
