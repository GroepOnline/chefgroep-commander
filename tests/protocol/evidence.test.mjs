import assert from 'node:assert/strict';
import test from 'node:test';
import { EvidenceValidationError, buildRunEvidence } from '../../packages/evidence/src/index.js';
import { RUN_RESULT_REQUIRED, createRunResult, newId } from '../../packages/protocol/src/index.js';

function runInput(overrides = {}) {
  return {
    device_id: newId('dev'),
    session_id: newId('ses'),
    job_id: newId('job'),
    status: 'exited',
    exit_code: 0,
    stdout: '',
    stderr: '',
    snapshot_id: 'snap_evidence',
    audit_id: 'aud_evidence',
    ...overrides,
  };
}

test('RunResult blob refs become stdout/stderr EvidenceRefs and a Brain-safe statement', () => {
  const stdout = 'STDOUT_BULK_MARKER_' + 'x'.repeat(64);
  const stderr = 'STDERR_BULK_MARKER_' + 'y'.repeat(64);
  const runResult = createRunResult(runInput({ stdout, stderr }), { maxWindowBytes: 8 });
  const bundle = buildRunEvidence(runResult);

  assert.deepEqual(
    bundle.evidence_refs.map((ref) => ref.kind),
    ['stdout', 'stderr']
  );
  assert.equal(bundle.evidence_refs[0].id, runResult.stdout_blob_ref.id);
  assert.equal(bundle.evidence_refs[1].id, runResult.stderr_blob_ref.id);
  for (const ref of bundle.evidence_refs) {
    assert.equal(ref.snapshot_id, 'snap_evidence');
    assert.equal(ref.audit_id, 'aud_evidence');
  }
  assert.equal(bundle.brain_statement.statement, `Run ${runResult.job_id} exited with code 0.`);
  assert.equal(bundle.brain_statement.evidence_refs, bundle.evidence_refs);
  assert.doesNotMatch(JSON.stringify(bundle), /STDOUT_BULK_MARKER|STDERR_BULK_MARKER/);
});

test('evidence construction is additive and keeps all existing RunResult fields required', () => {
  const runResult = createRunResult(runInput());
  const bundle = buildRunEvidence(runResult);
  for (const key of RUN_RESULT_REQUIRED) {
    assert.equal(Object.hasOwn(runResult, key), true, key);
  }
  assert.deepEqual(bundle.evidence_refs, []);
  assert.equal(bundle.brain_statement.evidence_refs.length, 0);
});

test('builder rejects inconsistent or non-truncated RunResult blob metadata', () => {
  const runResult = createRunResult(runInput({ stdout: 'truncated output' }), {
    maxWindowBytes: 4,
  });
  assert.throws(
    () =>
      buildRunEvidence({
        ...runResult,
        stdout_blob_ref: {
          ...runResult.stdout_blob_ref,
          bytes: runResult.stdout_blob_ref.bytes - 1,
        },
      }),
    EvidenceValidationError
  );
  assert.throws(
    () =>
      buildRunEvidence({
        ...runResult,
        stdout: 'x'.repeat(runResult.stdout_cursor),
      }),
    /requires a truncated output window/
  );
  assert.throws(
    () =>
      buildRunEvidence({
        ...runResult,
        stdout_blob_ref: null,
      }),
    /required when the output window is truncated/
  );
  assert.throws(
    () =>
      buildRunEvidence(
        {
          ...runResult,
          status: 'invented',
        },
        { statement: 'Caller supplied summary.' }
      ),
    /unsupported status/
  );
});

test('builder rejects unsafe output cursors before comparing blob metadata', () => {
  const runResult = createRunResult(runInput({ stdout: 'truncated output' }), {
    maxWindowBytes: 4,
  });
  assert.throws(
    () => buildRunEvidence({ ...runResult, stdout_cursor: Number.MAX_SAFE_INTEGER + 1 }),
    /cursor.*invalid/
  );
});

test('built evidence IDs remain stable independently of target lifecycle', () => {
  let runResult = createRunResult(runInput({ stdout: 'persist me beyond target destruction' }), {
    maxWindowBytes: 4,
  });
  const bundle = buildRunEvidence(runResult);
  const evidenceId = bundle.evidence_refs[0].id;
  runResult = null;
  assert.equal(runResult, null);
  assert.match(evidenceId, /^sha256:[0-9a-f]{64}$/);
  assert.equal(bundle.evidence_refs[0].id, evidenceId);
});
