import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRAIN_STATEMENT_MAX_CHARS,
  BRAIN_STATEMENT_MAX_REFS,
  EVIDENCE_ARTIFACT_KINDS,
  EvidenceValidationError,
  createBrainStatement,
  createEvidenceRef,
} from '../../packages/evidence/src/index.js';

function refInput(overrides = {}) {
  const sha256 = 'a'.repeat(64);
  return {
    id: `sha256:${sha256}`,
    sha256,
    bytes: 42,
    kind: 'test',
    ...overrides,
  };
}

test('EvidenceRef is an immutable content-addressed identifier without payload bytes', () => {
  const ref = createEvidenceRef({
    ...refInput(),
    snapshot_id: 'snap_test',
    audit_id: 'aud_test',
  });
  assert.deepEqual(ref, {
    id: `sha256:${'a'.repeat(64)}`,
    sha256: 'a'.repeat(64),
    bytes: 42,
    kind: 'test',
    snapshot_id: 'snap_test',
    audit_id: 'aud_test',
  });
  assert.equal(Object.isFrozen(ref), true);
  assert.deepEqual(EVIDENCE_ARTIFACT_KINDS, [
    'stdout',
    'stderr',
    'patch',
    'manifest',
    'snapshot',
    'rollback',
    'test',
  ]);
  assert.throws(
    () => createEvidenceRef({ ...refInput(), data: Buffer.from('raw artifact') }),
    /unsupported field data/
  );
  assert.throws(
    () => createEvidenceRef({ ...refInput(), id: `sha256:${'b'.repeat(64)}` }),
    /must match/
  );
});

test('EvidenceRef rejects unsafe numeric sizes', () => {
  assert.throws(
    () => createEvidenceRef(refInput({ bytes: Number.MAX_SAFE_INTEGER + 1 })),
    /safe integer/
  );
});

test('BrainStatement accepts compact printable text and typed evidence refs', () => {
  const result = createBrainStatement({
    statement: 'CHE-193 tests passed.',
    evidence_refs: [refInput()],
  });
  assert.equal(result.statement, 'CHE-193 tests passed.');
  assert.equal(result.evidence_refs[0].kind, 'test');
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.evidence_refs), true);
});

test('BrainStatement fails closed for audit-shaped and credential-shaped secrets', () => {
  for (const statement of [
    `Authorization used Bearer ${'a'.repeat(24)}`,
    `GitHub token ghp_${'a'.repeat(36)}`,
    'password=hunter2',
    'The secret is hunter2',
    `JWT eyJ${'a'.repeat(12)}.${'b'.repeat(12)}.${'c'.repeat(12)}`,
    'Key -----BEGIN OPENSSH PRIVATE KEY-----',
    'Fetched https://operator:credential@example.invalid/repo',
  ]) {
    assert.throws(
      () => createBrainStatement({ statement, evidence_refs: [] }),
      EvidenceValidationError,
      statement
    );
  }
});

test('BrainStatement rejects terminal-dump shapes and both text bounds', () => {
  assert.throws(
    () => createBrainStatement({ statement: 'line one\nline two', evidence_refs: [] }),
    /printable single-line/
  );
  assert.throws(
    () =>
      createBrainStatement({
        statement: 'x'.repeat(BRAIN_STATEMENT_MAX_CHARS + 1),
        evidence_refs: [],
      }),
    /characters/
  );
  assert.throws(
    () => createBrainStatement({ statement: '€'.repeat(200), evidence_refs: [] }),
    /bytes/
  );
  assert.throws(
    () =>
      createBrainStatement({
        statement: 'Bounded references.',
        evidence_refs: Array.from({ length: BRAIN_STATEMENT_MAX_REFS + 1 }, () => refInput()),
      }),
    /references/
  );
});

test('EvidenceRef round-trips as a frozen identifier with an exact key set', () => {
  const ref = createEvidenceRef({
    ...refInput({ kind: 'snapshot' }),
    snapshot_id: 'snap_destroyed_target',
    audit_id: 'aud_destroyed_target',
  });
  assert.equal(Object.isFrozen(ref), true);
  assert.deepEqual(Object.keys(ref).sort(), [
    'audit_id',
    'bytes',
    'id',
    'kind',
    'sha256',
    'snapshot_id',
  ]);
  const restored = JSON.parse(JSON.stringify(ref));
  assert.deepEqual(restored, { ...ref });
  assert.equal('url' in restored, false);
  assert.equal('path' in restored, false);
  assert.equal('data' in restored, false);
  assert.equal('content' in restored, false);
});
