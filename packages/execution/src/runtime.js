import { ExecutionCoordinator } from './coordinator.js';

export class OperationNotAppliedError extends Error {
  constructor(message, evidence = null) {
    super(message);
    this.name = 'OperationNotAppliedError';
    this.known_not_applied = true;
    this.evidence = evidence;
  }
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function handlerFrom(group, operation, selector = null) {
  if (typeof group === 'function') return group;
  if (!group || typeof group !== 'object') return null;
  const key = selector || operation.action;
  return group[key] || group[operation.action] || group.default || null;
}
function topologicalOrder(plan) {
  const byId = new Map(plan.operations.map((operation) => [operation.operation_id, operation]));
  const visited = new Set();
  const order = [];
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    for (const dependency of byId.get(id).depends_on) visit(dependency);
    order.push(id);
  }
  for (const operation of plan.operations) visit(operation.operation_id);
  return order;
}

function executionStatus(snapshot, haltReason = null) {
  if (haltReason?.startsWith('irreversible_verification_failure:')) return 'needs_reconcile';
  const states = new Set(snapshot.operations.map((operation) => operation.state));
  if ([...states].some((state) => state.includes('unknown'))) return 'needs_reconcile';
  if ([...states].some((state) => state.startsWith('rollback_') && state !== 'rollback_verified')) {
    return 'recovery_failed';
  }
  if (states.has('verify_failed') || states.has('apply_failed')) return 'failed';
  if (states.has('rollback_verified')) return 'recovered';
  if (snapshot.operations.every((operation) => operation.state === 'verified')) return 'verified';
  return 'incomplete';
}
export class ExecutionRuntime {
  constructor({ plan, coordinator = null, ledger = null, handlers = {}, onEvent = null } = {}) {
    this.coordinator = coordinator || new ExecutionCoordinator({ plan, ledger });
    this.handlers = handlers;
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this.eventDeliveryFailureCount = 0;
    this.eventDeliveryFailureTypes = new Set();
    this.applyPromises = new Map();
    this.verifyPromises = new Map();
    this.recoveryPromises = new Map();
    this.rollbackPromises = new Map();
    this.halted = false;
    this.halt_reason = null;
    this.topology = topologicalOrder(this.coordinator.plan);
  }

  _emit(event) {
    if (!this.onEvent) return;
    try {
      this.onEvent({ execution_id: this.coordinator.executionId, ...event });
    } catch {
      // Event delivery is observational and must never alter execution semantics.
      // Keep only bounded, non-sensitive failure metadata in the run result.
      this.eventDeliveryFailureCount += 1;
      if (typeof event?.type === 'string' && event.type) {
        this.eventDeliveryFailureTypes.add(event.type);
      }
    }
  }

  _activeOperationCount() {
    const ids = new Set([...this.applyPromises.keys(), ...this.verifyPromises.keys()]);
    return ids.size;
  }

  _context(record) {
    return {
      execution_id: this.coordinator.executionId,
      operation: clone(record),
      coordinator: this.coordinator,
    };
  }
  _handler(kind, record) {
    const selector = kind === 'verify' ? record.verifier : null;
    return handlerFrom(this.handlers[kind], record, selector);
  }

  _validateHandlers() {
    for (const operation of this.coordinator.plan.operations) {
      if (!this._handler('apply', operation)) {
        throw new Error(`missing apply handler for ${operation.action}`);
      }
      if (!this._handler('verify', operation)) {
        throw new Error(`missing verify handler for ${operation.verifier || operation.action}`);
      }
      if (operation.side_effect.class !== 'irreversible') {
        if (!this._handler('rollback', operation)) {
          throw new Error(`missing rollback handler for ${operation.action}`);
        }
        if (!this._handler('verifyRollback', operation)) {
          throw new Error(`missing rollback verifier for ${operation.action}`);
        }
      }
    }
  }

  _halt(reason) {
    if (this.halted) return;
    this.halted = true;
    this.halt_reason = reason;
    this._emit({ type: 'execution.halted', reason });
  }
  _launchApply(operationId) {
    const promise = this._applyOne(operationId)
      .catch((error) => {
        this._halt(`runtime_apply_internal:${operationId}:${errorMessage(error)}`);
      })
      .finally(() => this.applyPromises.delete(operationId));
    this.applyPromises.set(operationId, promise);
  }

  async _applyOne(operationId) {
    const record = this.coordinator.get(operationId);
    const handler = this._handler('apply', record);
    this._emit({ type: 'operation.dispatched', operation_id: operationId });
    try {
      const receipt = await handler(this._context(record));
      this.coordinator.applied(operationId, receipt || {});
      this._emit({ type: 'operation.applied', operation_id: operationId });
      // onEvent is synchronous and may re-enter coordinator state. Re-read instead
      // of trusting the pre-event applied snapshot before launching verification.
      if (this.coordinator.get(operationId).state === 'applied') this._launchVerify(operationId);
    } catch (error) {
      const knownNotApplied = error?.known_not_applied === true;
      const failed = this.coordinator.failApply(operationId, {
        knownNotApplied,
        reason: errorMessage(error),
        evidence: error?.evidence ?? null,
      });
      this._emit({ type: `operation.${failed.state}`, operation_id: operationId });
      if (!knownNotApplied) this._halt(`apply_unknown:${operationId}`);
    }
  }
  _launchVerify(operationId) {
    const promise = this._verifyOne(operationId)
      .then((result) => {
        if (result?.recover) this._launchRecovery(operationId);
      })
      .catch((error) => {
        this._halt(`runtime_verify_internal:${operationId}:${errorMessage(error)}`);
      })
      .finally(() => this.verifyPromises.delete(operationId));
    this.verifyPromises.set(operationId, promise);
  }

  async _verifyOne(operationId) {
    if (this.coordinator.get(operationId).state === 'tainted') {
      this._emit({ type: 'operation.verification_superseded', operation_id: operationId });
      return null;
    }
    const record = this.coordinator.startVerification(operationId);
    const handler = this._handler('verify', record);
    this._emit({ type: 'operation.verifying', operation_id: operationId });
    try {
      const result = await withTimeout(
        handler({
          ...this._context(record),
          applied_receipt: clone(record.applied_receipt),
        }),
        record.verification_policy.timeout_ms,
        `verification ${operationId}`
      );
      if (this.coordinator.get(operationId).state === 'tainted') {
        this._emit({ type: 'operation.verification_superseded', operation_id: operationId });
        return null;
      }
      if (!result || typeof result.ok !== 'boolean') {
        throw new Error('verifier must return { ok: boolean }');
      }
      const completed = this.coordinator.completeVerification(operationId, result);
      this._emit({ type: `operation.${completed.state}`, operation_id: operationId });
      return completed.state === 'verify_failed' ? { recover: true } : null;
    } catch (error) {
      if (this.coordinator.get(operationId).state === 'tainted') return null;
      this.coordinator.markVerificationUnknown(operationId, { reason: errorMessage(error) });
      this._emit({ type: 'operation.verify_unknown', operation_id: operationId });
      this._halt(`verify_unknown:${operationId}`);
      return null;
    }
  }
  _launchRecovery(failedId) {
    if (this.recoveryPromises.has(failedId)) return;
    const promise = this._recoverFailure(failedId)
      .catch((error) => {
        this._halt(`runtime_recovery_internal:${failedId}:${errorMessage(error)}`);
      })
      .finally(() => this.recoveryPromises.delete(failedId));
    this.recoveryPromises.set(failedId, promise);
  }

  _affectedBy(failedId) {
    return this.topology.filter((id) => {
      if (id === failedId) return true;
      const record = this.coordinator.get(id);
      return Array.isArray(record.tainted_by) && record.tainted_by.includes(failedId);
    });
  }

  async _settleAffected(operationId, failedId) {
    const apply = this.applyPromises.get(operationId);
    if (apply) await apply;
    const verify = this.verifyPromises.get(operationId);
    if (verify && operationId !== failedId) await verify;
  }
  async _recoverFailure(failedId) {
    const affected = this._affectedBy(failedId).reverse();
    this._emit({ type: 'recovery.started', failed_operation_id: failedId, affected });
    for (const operationId of affected) {
      await this._settleAffected(operationId, failedId);
      const record = this.coordinator.get(operationId);
      if (['rollback_verified', 'cancelled', 'apply_failed'].includes(record.state)) continue;
      if (record.state === 'apply_unknown' || record.state === 'verify_unknown') {
        this._halt(`recovery_requires_reconcile:${operationId}`);
        return;
      }
      if (
        record.state === 'admitted' ||
        record.state === 'dispatched' ||
        (record.state === 'tainted' && !record.applied_receipt)
      ) {
        this.coordinator.cancel(operationId);
        this._emit({ type: 'operation.cancelled', operation_id: operationId });
        continue;
      }
      if (!['verify_failed', 'tainted'].includes(record.state)) continue;
      if (record.side_effect.class === 'irreversible') {
        this._halt(`irreversible_verification_failure:${operationId}`);
        return;
      }
      const recovered = await this._recoverOperation(operationId);
      if (!recovered) return;
    }
    this._emit({ type: 'recovery.completed', failed_operation_id: failedId });
  }
  async _recoverOperation(operationId) {
    const existing = this.rollbackPromises.get(operationId);
    if (existing) return existing;
    const promise = this._rollbackOne(operationId).finally(() =>
      this.rollbackPromises.delete(operationId)
    );
    this.rollbackPromises.set(operationId, promise);
    return promise;
  }
  async _rollbackOne(operationId) {
    const started = this.coordinator.startRollback(operationId);
    const rollback = this._handler('rollback', started);
    this._emit({ type: 'operation.rolling_back', operation_id: operationId });
    let receipt;
    try {
      receipt = await rollback({
        ...this._context(started),
        applied_receipt: clone(started.applied_receipt),
      });
      this.coordinator.completeRollback(operationId, receipt || {});
      this._emit({ type: 'operation.rolled_back', operation_id: operationId });
    } catch (error) {
      this.coordinator.failRollback(operationId, {
        unknown: true,
        reason: errorMessage(error),
        evidence: error?.evidence ?? null,
      });
      this._emit({ type: 'operation.rollback_failed', operation_id: operationId });
      this._halt(`rollback_failed:${operationId}`);
      return false;
    }

    return this._verifyRollbackOne(operationId, receipt);
  }
  async _verifyRollbackOne(operationId, receipt) {
    const record = this.coordinator.get(operationId);
    const verifyRollback = this._handler('verifyRollback', record);
    try {
      const result = await withTimeout(
        verifyRollback({
          ...this._context(record),
          rollback_receipt: clone(receipt),
        }),
        record.verification_policy.timeout_ms,
        `rollback verification ${operationId}`
      );
      if (!result || typeof result.ok !== 'boolean') {
        throw new Error('rollback verifier must return { ok: boolean }');
      }
      if (!result.ok) {
        this.coordinator.failRollbackVerification(operationId, {
          unknown: false,
          reason: result.reason ?? null,
          evidence: result.evidence ?? null,
        });
        this._emit({ type: 'operation.rollback_verify_failed', operation_id: operationId });
        this._halt(`rollback_verify_failed:${operationId}`);
        return false;
      }
      this.coordinator.verifyRollback(operationId, result);
      this._emit({ type: 'operation.rollback_verified', operation_id: operationId });
      return true;
    } catch (error) {
      if (this.coordinator.get(operationId).state !== 'rolled_back') return false;
      this.coordinator.failRollbackVerification(operationId, {
        unknown: true,
        reason: errorMessage(error),
      });
      this._emit({ type: 'operation.rollback_verify_unknown', operation_id: operationId });
      this._halt(`rollback_verify_unknown:${operationId}`);
      return false;
    }
  }
  _dispatchReady() {
    if (this.halted) return 0;
    let launched = 0;
    const limit = this.coordinator.plan.max_speculative_depth;
    while (this._activeOperationCount() < limit) {
      const next = this.coordinator.ready()[0];
      if (!next) break;
      this.coordinator.dispatch(next);
      this._launchApply(next);
      launched += 1;
    }
    return launched;
  }

  _activePromises() {
    return [
      ...this.applyPromises.values(),
      ...this.verifyPromises.values(),
      ...this.recoveryPromises.values(),
    ];
  }

  async run() {
    this._validateHandlers();
    this._emit({ type: 'execution.started' });
    while (true) {
      this._dispatchReady();
      const active = this._activePromises();
      if (active.length === 0) break;
      await Promise.race(active);
    }
    const snapshot = this.coordinator.snapshot();
    const status = executionStatus(snapshot, this.halt_reason);
    this._emit({ type: 'execution.completed', status });
    return {
      status,
      halted: this.halted,
      halt_reason: this.halt_reason,
      event_delivery: {
        failure_count: this.eventDeliveryFailureCount,
        failed_event_types: [...this.eventDeliveryFailureTypes].sort(),
      },
      ...snapshot,
    };
  }
}
