import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ExecutionCoordinator,
  ExecutionLedger,
  InvalidExecutionError,
  normalizeExecutionPlan,
} from '../../packages/execution/src/index.js';

function op(id, extra = {}) {
  return {
    operation_id: id,
    action: `test.${id}`,
    side_effect: { class: 'reversible' },
    rollback: { mode: 'pre_image' },
    ...extra,
  };
}

function apply(coordinator, id) {
  coordinator.dispatch(id);
  coordinator.applied(id, { snapshot_id: `snap_${id}` });
}
test('execution plans fail closed on side-effect semantics and dependency cycles', () => {
  assert.throws(
    () => normalizeExecutionPlan({ operations: [{ operation_id: 'a', action: 'x' }] }),
    InvalidExecutionError
  );
  assert.throws(
    () =>
      normalizeExecutionPlan({
        operations: [op('a', { depends_on: ['b'] }), op('b', { depends_on: ['a'] })],
      }),
    /dependency cycle/
  );
  const plan = normalizeExecutionPlan({
    operations: [
      {
        operation_id: 'publish',
        action: 'external.publish',
        depends_on: [],
        side_effect: { class: 'irreversible', speculative_allowed: true },
        rollback: { mode: 'none' },
      },
    ],
  });
  assert.equal(plan.operations[0].dependency_requirement, 'verified');
  assert.equal(plan.operations[0].side_effect.speculative_allowed, false);
  assert.equal(plan.operations[0].verification_policy.timeout_ms, 30_000);
  assert.throws(
    () =>
      normalizeExecutionPlan({
        operations: [op('bad-timeout', { verification: { timeout_ms: 0 } })],
      }),
    /verification.timeout_ms/
  );
});
test('bounded speculation allows five unverified operations and releases the next after verification', () => {
  const coordinator = new ExecutionCoordinator({
    plan: {
      execution_id: 'exec-window',
      max_speculative_depth: 5,
      operations: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => op(id)),
    },
  });
  for (const id of ['a', 'b', 'c', 'd', 'e']) apply(coordinator, id);
  assert.equal(coordinator.speculativeDepth(), 5);
  assert.equal(coordinator.canDispatch('f'), false);
  coordinator.startVerification('a');
  coordinator.completeVerification('a', { ok: true, evidence: { hash: 'sha256:a' } });
  assert.equal(coordinator.speculativeDepth(), 4);
  assert.equal(coordinator.canDispatch('f'), true);
  coordinator.dispatch('f');
  assert.equal(coordinator.speculativeDepth(), 5);
});
test('applied dependencies may pipeline while irreversible barriers wait for verified ancestors', () => {
  const coordinator = new ExecutionCoordinator({
    plan: {
      execution_id: 'exec-barrier',
      operations: [
        op('patch'),
        op('build', { depends_on: ['patch'] }),
        {
          operation_id: 'publish',
          action: 'external.publish',
          depends_on: ['build'],
          side_effect: { class: 'irreversible' },
          rollback: { mode: 'none' },
        },
      ],
    },
  });
  apply(coordinator, 'patch');
  assert.equal(coordinator.canDispatch('build'), true);
  apply(coordinator, 'build');
  assert.equal(coordinator.canDispatch('publish'), false);
  coordinator.completeVerification('build', { ok: true, evidence: { tests: 'green' } });
  assert.equal(coordinator.canDispatch('publish'), true);
});
test('verification failure taints descendants and rollback itself requires evidence and verification', () => {
  const coordinator = new ExecutionCoordinator({
    plan: {
      execution_id: 'exec-rollback',
      operations: [op('a'), op('b', { depends_on: ['a'] }), op('c', { depends_on: ['b'] })],
    },
  });
  apply(coordinator, 'a');
  apply(coordinator, 'b');
  apply(coordinator, 'c');
  coordinator.completeVerification('a', { ok: false, reason: 'postcondition mismatch' });
  assert.equal(coordinator.get('a').state, 'verify_failed');
  assert.equal(coordinator.get('b').state, 'tainted');
  assert.equal(coordinator.get('c').state, 'tainted');
  assert.deepEqual(coordinator.get('c').tainted_by, ['a']);
  coordinator.startRollback('c');
  assert.throws(() => coordinator.completeRollback('c', {}), /durable receipt/);
  coordinator.completeRollback('c', { snapshot_id: 'snap_c' });
  coordinator.verifyRollback('c', { ok: true, evidence: { hash: 'sha256:restored' } });
  assert.equal(coordinator.get('c').state, 'rollback_verified');
});
test('verified descendants are tainted when an upstream applied dependency later fails verification', () => {
  const coordinator = new ExecutionCoordinator({
    plan: {
      execution_id: 'exec-verified-descendant-taint',
      operations: [op('a'), op('b', { depends_on: ['a'] })],
    },
  });
  apply(coordinator, 'a');
  apply(coordinator, 'b');
  coordinator.completeVerification('b', { ok: true, evidence: { local: 'green' } });
  assert.equal(coordinator.get('b').state, 'verified');

  coordinator.completeVerification('a', { ok: false, reason: 'ancestor postcondition mismatch' });

  assert.equal(coordinator.get('b').state, 'tainted');
  assert.deepEqual(coordinator.get('b').tainted_by, ['a']);
  coordinator.startRollback('b');
  coordinator.completeRollback('b', { snapshot_id: 'snap_b' });
  coordinator.verifyRollback('b', { ok: true, evidence: { restored: true } });
  assert.equal(coordinator.get('b').state, 'rollback_verified');
});
test('execution ledger persists references and receipts atomically without pre-image bytes', () => {
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-exec-'));
  const ledger = new ExecutionLedger({ persistDir });
  const plan = { execution_id: 'exec-persist', operations: [op('patch')] };
  const coordinator = new ExecutionCoordinator({ plan, ledger });
  apply(coordinator, 'patch');
  coordinator.completeVerification('patch', { ok: false, reason: 'bad state' });
  coordinator.startRollback('patch');
  coordinator.completeRollback('patch', {
    pre_image_ref: 'snapshot://snap_patch',
    audit_id: 'audit_1',
  });

  const restored = ledger.load('exec-persist');
  assert.equal(restored.operations[0].state, 'rolled_back');
  assert.equal(restored.operations[0].applied_receipt.snapshot_id, 'snap_patch');
  assert.equal(restored.operations[0].rollback_receipt.pre_image_ref, 'snapshot://snap_patch');
  assert.equal(JSON.stringify(restored).includes('raw_pre_image'), false);
  const mode = fs.statSync(ledger.fileFor('exec-persist')).mode & 0o777;
  assert.equal(mode, 0o600);
});
test('execution ledger persists only allowlisted durable receipt references', () => {
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-exec-receipt-redaction-'));
  const ledger = new ExecutionLedger({ persistDir });
  const coordinator = new ExecutionCoordinator({
    plan: { execution_id: 'exec-receipt-redaction', operations: [op('patch')] },
    ledger,
  });
  coordinator.dispatch('patch');
  coordinator.applied('patch', {
    snapshot_id: 'snap_patch',
    audit_id: 'audit_apply',
    raw_pre_image: 'secret-bytes',
    token: 'secret-token',
  });
  coordinator.completeVerification('patch', { ok: false, reason: 'force recovery' });
  coordinator.startRollback('patch');
  coordinator.completeRollback('patch', {
    pre_image_ref: 'snapshot://snap_patch',
    audit_id: 'audit_rollback',
    raw_pre_image: 'restored-secret-bytes',
    token: 'restored-secret-token',
  });

  const restored = ledger.load('exec-receipt-redaction');
  assert.deepEqual(restored.operations[0].applied_receipt, {
    snapshot_id: 'snap_patch',
    audit_id: 'audit_apply',
  });
  assert.deepEqual(restored.operations[0].rollback_receipt, {
    pre_image_ref: 'snapshot://snap_patch',
    audit_id: 'audit_rollback',
  });
  const serialized = JSON.stringify(restored);
  assert.equal(serialized.includes('secret-bytes'), false);
  assert.equal(serialized.includes('secret-token'), false);
});

test('compensatable admission requires an explicit compensation action', () => {
  assert.throws(
    () =>
      normalizeExecutionPlan({
        operations: [
          {
            operation_id: 'restart',
            action: 'service.restart',
            side_effect: { class: 'compensatable' },
            rollback: { mode: 'compensation' },
          },
        ],
      }),
    /compensation_action/
  );
  const plan = normalizeExecutionPlan({
    operations: [
      {
        operation_id: 'restart',
        action: 'service.restart',
        side_effect: { class: 'compensatable' },
        rollback: { mode: 'compensation', compensation_action: 'service.restore_previous' },
      },
    ],
  });
  assert.equal(plan.operations[0].rollback.compensation_action, 'service.restore_previous');
});

test('explicit non-speculative reversible operations default to verified dependencies', () => {
  const plan = normalizeExecutionPlan({
    operations: [
      op('a'),
      op('b', {
        depends_on: ['a'],
        side_effect: { class: 'reversible', speculative_allowed: false },
      }),
    ],
  });
  assert.equal(plan.operations[1].side_effect.speculative_allowed, false);
  assert.equal(plan.operations[1].dependency_requirement, 'verified');
});
test('non-speculative operations cannot override the verified dependency barrier', () => {
  assert.throws(
    () =>
      normalizeExecutionPlan({
        operations: [
          op('a'),
          op('b', {
            depends_on: ['a'],
            dependency_requirement: 'applied',
            side_effect: { class: 'reversible', speculative_allowed: false },
          }),
        ],
      }),
    /non-speculative operations require dependency_requirement=verified/
  );
});
test('unapplied tainted descendants cancel instead of pretending to roll back', () => {
  const coordinator = new ExecutionCoordinator({
    plan: {
      execution_id: 'exec-unapplied-taint',
      operations: [op('a'), op('b', { depends_on: ['a'] })],
    },
  });
  apply(coordinator, 'a');
  coordinator.dispatch('b');
  coordinator.completeVerification('a', { ok: false, reason: 'invalid postcondition' });
  assert.equal(coordinator.get('b').state, 'tainted');
  assert.equal(coordinator.get('b').applied_receipt, null);
  assert.throws(() => coordinator.startRollback('b'), /never applied/);
  coordinator.cancel('b');
  assert.equal(coordinator.get('b').state, 'cancelled');
});
test('ledger rejects unknown states instead of restoring untrusted runtime authority', () => {
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-exec-corrupt-'));
  const ledger = new ExecutionLedger({ persistDir });
  fs.writeFileSync(
    ledger.fileFor('exec-corrupt'),
    JSON.stringify({
      schema_version: 1,
      execution_id: 'exec-corrupt',
      operations: [{ operation_id: 'a', state: 'made_up_state' }],
    }),
    { mode: 0o600 }
  );
  assert.throws(() => ledger.load('exec-corrupt'), /structurally invalid/);
});

for (const outcome of ['verified', 'verify_failed', 'verify_unknown', 'rollback_verified']) {
  test(`execution ledger filters verifier payloads for ${outcome}`, () => {
    const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-verifier-evidence-'));
    try {
      const ledger = new ExecutionLedger({ persistDir });
      const coordinator = new ExecutionCoordinator({
        plan: { execution_id: 'evidence-test', operations: [op('patch')] },
        ledger,
      });
      const evidence = { audit_id: 'audit_safe', token: 'test-secret', payload: { raw: 'test-bytes' } };
      apply(coordinator, 'patch');
      if (outcome === 'verify_unknown') {
        coordinator.markVerificationUnknown('patch', { evidence });
      } else {
        coordinator.completeVerification('patch', { ok: outcome === 'verified', evidence });
        if (outcome === 'rollback_verified') {
          coordinator.startRollback('patch');
          coordinator.completeRollback('patch', { snapshot_id: 'snap_restore' });
          coordinator.verifyRollback('patch', { ok: true, evidence });
        }
      }
      const saved = ledger.load('evidence-test').operations[0];
      assert.equal(saved.state, outcome);
      assert.deepEqual(saved.verification.evidence, { audit_id: 'audit_safe' });
      if (outcome === 'rollback_verified') {
        assert.deepEqual(saved.rollback_verification.evidence, { audit_id: 'audit_safe' });
      }
      const bytes = fs.readFileSync(ledger.fileFor('evidence-test'), 'utf8');
      assert.equal(bytes.includes('test-secret'), false);
      assert.equal(bytes.includes('test-bytes'), false);
    } finally {
      fs.rmSync(persistDir, { recursive: true, force: true });
    }
  });
}
