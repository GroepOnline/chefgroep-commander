import assert from 'node:assert/strict';
import test from 'node:test';
import { ExecutionRuntime, OperationNotAppliedError } from '../../packages/execution/src/index.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('condition timed out');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
function op(id, dependsOn = []) {
  return {
    operation_id: id,
    action: 'test.apply',
    depends_on: dependsOn,
    side_effect: { class: 'reversible' },
  };
}

test('scheduler keeps at most five unverified operations in flight', async () => {
  const verify = new Map(Array.from({ length: 6 }, (_, i) => [`op_${i + 1}`, deferred()]));
  const applied = [];
  const plan = {
    max_speculative_depth: 5,
    operations: Array.from({ length: 6 }, (_, i) => op(`op_${i + 1}`, i === 0 ? [] : [`op_${i}`])),
  };
  const runtime = new ExecutionRuntime({
    plan,
    handlers: {
      apply: async ({ operation }) => {
        applied.push(operation.operation_id);
        return { pre_image_ref: `pre:${operation.operation_id}` };
      },
      verify: async ({ operation }) => {
        await verify.get(operation.operation_id).promise;
        return { ok: true, evidence: `verified:${operation.operation_id}` };
      },
      rollback: async ({ operation }) => ({ pre_image_ref: `restore:${operation.operation_id}` }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const running = runtime.run();
  await waitFor(() => applied.length === 5);
  assert.deepEqual(applied, ['op_1', 'op_2', 'op_3', 'op_4', 'op_5']);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(applied.includes('op_6'), false);
  verify.get('op_1').resolve();
  await waitFor(() => applied.includes('op_6'));
  for (let i = 2; i <= 6; i += 1) verify.get(`op_${i}`).resolve();
  const result = await running;
  assert.equal(result.status, 'verified');
  assert.equal(result.halted, false);
});
test('late ancestor verification failure rolls back descendants in reverse DAG order', async () => {
  const failA = deferred();
  const applied = [];
  const rolledBack = [];
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b', ['op_a']), op('op_c', ['op_b'])] },
    handlers: {
      apply: async ({ operation }) => {
        applied.push(operation.operation_id);
        return { pre_image_ref: `pre:${operation.operation_id}` };
      },
      verify: async ({ operation }) => {
        if (operation.operation_id === 'op_a') {
          await failA.promise;
          return { ok: false, reason: 'postcondition mismatch' };
        }
        return { ok: true };
      },
      rollback: async ({ operation }) => {
        rolledBack.push(operation.operation_id);
        return { pre_image_ref: `restore:${operation.operation_id}` };
      },
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const running = runtime.run();
  await waitFor(() => applied.length === 3);
  failA.resolve();
  const result = await running;
  assert.equal(result.status, 'recovered');
  assert.deepEqual(rolledBack, ['op_c', 'op_b', 'op_a']);
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_a').state,
    'rollback_verified'
  );
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_b').state,
    'rollback_verified'
  );
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_c').state,
    'rollback_verified'
  );
});

test('generic apply exception is unknown and halts dependent dispatch', async () => {
  const applied = [];
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b', ['op_a'])] },
    handlers: {
      apply: async ({ operation }) => {
        applied.push(operation.operation_id);
        if (operation.operation_id === 'op_a') throw new Error('socket vanished after send');
        return { pre_image_ref: 'pre:b' };
      },
      verify: async () => ({ ok: true }),
      rollback: async () => ({ pre_image_ref: 'restore:a' }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'needs_reconcile');
  assert.equal(result.halted, true);
  assert.match(result.halt_reason, /^apply_unknown:op_a$/);
  assert.deepEqual(applied, ['op_a']);
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_a').state,
    'apply_unknown'
  );
  assert.equal(result.operations.find((item) => item.operation_id === 'op_b').state, 'admitted');
});

test('explicit not-applied error is a known failure rather than world uncertainty', async () => {
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a')] },
    handlers: {
      apply: async () => {
        throw new OperationNotAppliedError('precondition rejected', { code: 'STALE_HASH' });
      },
      verify: async () => ({ ok: true }),
      rollback: async () => ({ pre_image_ref: 'unused' }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'failed');
  assert.equal(result.halted, false);
  assert.equal(result.operations[0].state, 'apply_failed');
  assert.equal(result.operations[0].apply_failure.known_not_applied, true);
});
test('known apply failure persists only allowlisted durable evidence', async () => {
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a')] },
    handlers: {
      apply: async () => {
        throw new OperationNotAppliedError('precondition rejected', {
          code: 'STALE_HASH',
          audit_id: 'audit_safe',
          token: 'secret-token',
          raw_payload: 'secret-bytes',
        });
      },
      verify: async () => ({ ok: true }),
      rollback: async () => ({ pre_image_ref: 'unused' }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const result = await runtime.run();
  assert.deepEqual(result.operations[0].apply_failure.evidence, {
    code: 'STALE_HASH',
    audit_id: 'audit_safe',
  });
  assert.equal(JSON.stringify(result).includes('secret-token'), false);
  assert.equal(JSON.stringify(result).includes('secret-bytes'), false);
});

test('verification uncertainty taints applied descendants and halts without guessing rollback', async () => {
  const failVerify = deferred();
  const applied = [];
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b', ['op_a'])] },
    handlers: {
      apply: async ({ operation }) => {
        applied.push(operation.operation_id);
        return { pre_image_ref: `pre:${operation.operation_id}` };
      },
      verify: async ({ operation }) => {
        if (operation.operation_id === 'op_a') {
          await failVerify.promise;
          throw new Error('verifier transport lost');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { ok: true };
      },
      rollback: async ({ operation }) => ({ pre_image_ref: `restore:${operation.operation_id}` }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const running = runtime.run();
  await waitFor(() => applied.length === 2);
  failVerify.resolve();
  const result = await running;
  assert.equal(result.status, 'needs_reconcile');
  assert.equal(result.halted, true);
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_a').state,
    'verify_unknown'
  );
  assert.equal(result.operations.find((item) => item.operation_id === 'op_b').state, 'tainted');
  assert.equal(
    result.operations.every((item) => item.rollback_receipt == null),
    true
  );
});

test('later ancestor failure preserves descendant verification uncertainty', async () => {
  const failAncestor = deferred();
  const failDescendant = deferred();
  const rolledBack = [];
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b', ['op_a'])] },
    handlers: {
      apply: async ({ operation }) => ({ pre_image_ref: `pre:${operation.operation_id}` }),
      verify: async ({ operation }) => {
        if (operation.operation_id === 'op_a') {
          await failAncestor.promise;
          return { ok: false, reason: 'ancestor mismatch' };
        }
        await failDescendant.promise;
        throw new Error('descendant verifier transport lost');
      },
      rollback: async ({ operation }) => {
        rolledBack.push(operation.operation_id);
        return { pre_image_ref: `restore:${operation.operation_id}` };
      },
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const running = runtime.run();
  await waitFor(() => runtime.coordinator.get('op_b').state === 'verifying');
  failDescendant.resolve();
  await waitFor(() => runtime.coordinator.get('op_b').state === 'verify_unknown');
  failAncestor.resolve();
  const result = await running;
  assert.equal(result.status, 'needs_reconcile');
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_b').state,
    'verify_unknown'
  );
  assert.equal(rolledBack.includes('op_b'), false);
});

test('failed rollback verification stops reverse recovery explicitly', async () => {
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a')] },
    handlers: {
      apply: async () => ({ pre_image_ref: 'pre:a' }),
      verify: async () => ({ ok: false, reason: 'bad state' }),
      rollback: async () => ({ pre_image_ref: 'restore:a' }),
      verifyRollback: async () => ({ ok: false, reason: 'restore mismatch' }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'recovery_failed');
  assert.equal(result.halted, true);
  assert.equal(result.operations[0].state, 'rollback_verify_failed');
  assert.match(result.halt_reason, /^rollback_verify_failed:op_a$/);
});
test('successful verification persists only allowlisted durable evidence', async () => {
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a')] },
    handlers: {
      apply: async () => ({ pre_image_ref: 'pre:a' }),
      verify: async () => ({
        ok: true,
        evidence: { audit_id: 'audit_safe', token: 'secret-token', raw_payload: 'secret-bytes' },
      }),
      rollback: async () => ({ pre_image_ref: 'restore:a' }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.operations[0].verification.evidence, { audit_id: 'audit_safe' });
  assert.equal(JSON.stringify(result).includes('secret-token'), false);
  assert.equal(JSON.stringify(result).includes('secret-bytes'), false);
});

test('rollback verification failure persists only allowlisted durable evidence', async () => {
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a')] },
    handlers: {
      apply: async () => ({ pre_image_ref: 'pre:a' }),
      verify: async () => ({ ok: false, reason: 'bad state' }),
      rollback: async () => ({ pre_image_ref: 'restore:a' }),
      verifyRollback: async () => ({
        ok: false,
        reason: 'restore mismatch',
        evidence: { audit_id: 'audit_safe', token: 'secret-token', raw_payload: 'secret-bytes' },
      }),
    },
  });
  const result = await runtime.run();
  assert.deepEqual(result.operations[0].rollback_verification.evidence, { audit_id: 'audit_safe' });
  assert.equal(JSON.stringify(result).includes('secret-token'), false);
  assert.equal(JSON.stringify(result).includes('secret-bytes'), false);
});

test('successful rollback verification persists only allowlisted durable evidence', async () => {
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a')] },
    handlers: {
      apply: async () => ({ pre_image_ref: 'pre:a' }),
      verify: async () => ({ ok: false, reason: 'bad state' }),
      rollback: async () => ({ pre_image_ref: 'restore:a' }),
      verifyRollback: async () => ({
        ok: true,
        evidence: { audit_id: 'audit_safe', token: 'secret-token', raw_payload: 'secret-bytes' },
      }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'recovered');
  assert.deepEqual(result.operations[0].rollback_verification.evidence, { audit_id: 'audit_safe' });
  assert.equal(JSON.stringify(result).includes('secret-token'), false);
  assert.equal(JSON.stringify(result).includes('secret-bytes'), false);
});

test('a descendant already applying may land its receipt after taint and is then rolled back', async () => {
  const failA = deferred();
  const finishC = deferred();
  const cStarted = deferred();
  const rolledBack = [];
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b', ['op_a']), op('op_c', ['op_b'])] },
    handlers: {
      apply: async ({ operation }) => {
        if (operation.operation_id === 'op_c') {
          cStarted.resolve();
          await finishC.promise;
        }
        return { pre_image_ref: `pre:${operation.operation_id}` };
      },
      verify: async ({ operation }) => {
        if (operation.operation_id === 'op_a') {
          await failA.promise;
          return { ok: false };
        }
        return { ok: true };
      },
      rollback: async ({ operation }) => {
        rolledBack.push(operation.operation_id);
        return { pre_image_ref: `restore:${operation.operation_id}` };
      },
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const running = runtime.run();
  await cStarted.promise;
  failA.resolve();
  await waitFor(() => runtime.coordinator.get('op_c').state === 'tainted');
  finishC.resolve();
  const result = await running;
  assert.equal(result.status, 'recovered');
  assert.deepEqual(rolledBack, ['op_c', 'op_b', 'op_a']);
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_c').state,
    'rollback_verified'
  );
});

test('re-entrant taint after apply prevents launching verification from a stale snapshot', async () => {
  let runtime;
  let verifyCalls = 0;
  runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b', ['op_a'])] },
    handlers: {
      apply: async ({ operation }) => ({ pre_image_ref: `pre:${operation.operation_id}` }),
      verify: async () => {
        verifyCalls += 1;
        return { ok: true };
      },
      rollback: async ({ operation }) => ({ pre_image_ref: `restore:${operation.operation_id}` }),
      verifyRollback: async () => ({ ok: true }),
    },
    onEvent: (event) => {
      if (event.type === 'operation.applied' && event.operation_id === 'op_b') {
        runtime.coordinator.completeVerification('op_a', { ok: false, reason: 'late failure' });
      }
    },
  });
  runtime.coordinator.dispatch('op_a');
  runtime.coordinator.applied('op_a', { pre_image_ref: 'pre:op_a' });
  runtime.coordinator.dispatch('op_b');

  await runtime._applyOne('op_b');

  assert.equal(runtime.coordinator.get('op_b').state, 'tainted');
  assert.equal(runtime.verifyPromises.has('op_b'), false);
  assert.equal(verifyCalls, 0);
});

test('event observer failure cannot corrupt an already-applied operation', async () => {
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a')] },
    handlers: {
      apply: async () => ({ pre_image_ref: 'pre:op_a' }),
      verify: async () => ({ ok: true }),
      rollback: async () => ({ pre_image_ref: 'restore:op_a' }),
      verifyRollback: async () => ({ ok: true }),
    },
    onEvent: (event) => {
      if (event.type === 'operation.applied') throw new Error('observer boom');
    },
  });

  const result = await runtime.run();

  assert.equal(result.status, 'verified');
  assert.equal(result.halted, false);
  assert.equal(result.operations[0].state, 'verified');
  assert.deepEqual(result.event_delivery, {
    failure_count: 1,
    failed_event_types: ['operation.applied'],
  });
});

test('verification entry treats pre-start taint as superseded instead of an internal halt', async () => {
  const events = [];
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b', ['op_a'])] },
    handlers: {
      apply: async ({ operation }) => ({ pre_image_ref: `pre:${operation.operation_id}` }),
      verify: async () => ({ ok: true }),
      rollback: async ({ operation }) => ({ pre_image_ref: `restore:${operation.operation_id}` }),
      verifyRollback: async () => ({ ok: true }),
    },
    onEvent: (event) => events.push(event),
  });
  runtime.coordinator.dispatch('op_a');
  runtime.coordinator.applied('op_a', { pre_image_ref: 'pre:op_a' });
  runtime.coordinator.dispatch('op_b');
  runtime.coordinator.applied('op_b', { pre_image_ref: 'pre:op_b' });
  runtime.coordinator.completeVerification('op_a', { ok: false, reason: 'late failure' });

  const result = await runtime._verifyOne('op_b');

  assert.equal(result, null);
  assert.equal(runtime.coordinator.get('op_b').state, 'tainted');
  assert.ok(events.some((event) => event.type === 'operation.verification_superseded'));
  assert.equal(runtime.halted, false);
});

test('a second ancestor failure cannot clobber an in-flight descendant rollback', async () => {
  const failA = deferred();
  const failB = deferred();
  const finishCRollback = deferred();
  const cRollbackStarted = deferred();
  const runtime = new ExecutionRuntime({
    plan: { operations: [op('op_a'), op('op_b'), op('op_c', ['op_a', 'op_b'])] },
    handlers: {
      apply: async ({ operation }) => ({ pre_image_ref: `pre:${operation.operation_id}` }),
      verify: async ({ operation }) => {
        if (operation.operation_id === 'op_a') {
          await failA.promise;
          return { ok: false, reason: 'a mismatch' };
        }
        if (operation.operation_id === 'op_b') {
          await failB.promise;
          return { ok: false, reason: 'b mismatch' };
        }
        return { ok: true };
      },
      rollback: async ({ operation }) => {
        if (operation.operation_id === 'op_c') {
          cRollbackStarted.resolve();
          await finishCRollback.promise;
        }
        return { pre_image_ref: `restore:${operation.operation_id}` };
      },
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const running = runtime.run();
  await waitFor(() => runtime.coordinator.get('op_c').state === 'verified');
  failA.resolve();
  await cRollbackStarted.promise;
  assert.equal(runtime.coordinator.get('op_c').state, 'rolling_back');
  failB.resolve();
  await waitFor(() => runtime.coordinator.get('op_b').verification?.ok === false);
  assert.equal(runtime.coordinator.get('op_c').state, 'rolling_back');
  finishCRollback.resolve();
  const result = await running;
  assert.equal(result.halted, false);
  assert.equal(result.status, 'recovered');
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_c').state,
    'rollback_verified'
  );
});

test('definitive failure does not stop a causally independent branch', async () => {
  const applied = [];
  const runtime = new ExecutionRuntime({
    plan: { max_speculative_depth: 1, operations: [op('op_a'), op('op_independent')] },
    handlers: {
      apply: async ({ operation }) => {
        applied.push(operation.operation_id);
        return { pre_image_ref: `pre:${operation.operation_id}` };
      },
      verify: async ({ operation }) => ({ ok: operation.operation_id !== 'op_a' }),
      rollback: async ({ operation }) => ({ pre_image_ref: `restore:${operation.operation_id}` }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'recovered');
  assert.equal(result.halted, false);
  assert.deepEqual(applied, ['op_a', 'op_independent']);
  assert.equal(
    result.operations.find((item) => item.operation_id === 'op_independent').state,
    'verified'
  );
});
test('verification deadline becomes verify_unknown instead of wedging the window forever', async () => {
  const runtime = new ExecutionRuntime({
    plan: {
      operations: [{ ...op('op_timeout'), verification: { timeout_ms: 10 } }],
    },
    handlers: {
      apply: async () => ({ pre_image_ref: 'pre:timeout' }),
      verify: async () => new Promise(() => {}),
      rollback: async () => ({ pre_image_ref: 'restore:timeout' }),
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'needs_reconcile');
  assert.equal(result.halted, true);
  assert.equal(result.operations[0].state, 'verify_unknown');
  assert.match(result.operations[0].verification.reason, /timed out after 10ms/);
});

test('irreversible verification failure becomes reconcile-required and is never auto-rolled back', async () => {
  let rollbackCalled = false;
  const runtime = new ExecutionRuntime({
    plan: {
      operations: [
        {
          operation_id: 'op_external',
          action: 'external.send',
          side_effect: { class: 'irreversible' },
        },
      ],
    },
    handlers: {
      apply: async () => ({ audit_id: 'aud_external' }),
      verify: async () => ({ ok: false, reason: 'remote state mismatch' }),
      rollback: async () => {
        rollbackCalled = true;
        return { audit_id: 'should-not-run' };
      },
      verifyRollback: async () => ({ ok: true }),
    },
  });
  const result = await runtime.run();
  assert.equal(result.status, 'needs_reconcile');
  assert.equal(result.halted, true);
  assert.equal(result.operations[0].state, 'verify_failed');
  assert.equal(rollbackCalled, false);
  assert.match(result.halt_reason, /^irreversible_verification_failure:op_external$/);
});
