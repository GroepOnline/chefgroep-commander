import { OPERATION_STATES, normalizeExecutionPlan } from './model.js';

const SPECULATIVE_STATES = new Set(['dispatched', 'applied', 'verifying']);
const APPLIED_STATES = new Set(['applied', 'verifying', 'verified']);
const ACTIVE_RECOVERY_STATES = new Set(['rolling_back', 'rolled_back']);
const TERMINAL_RECOVERY_STATES = new Set([
  'apply_failed',
  'apply_unknown',
  'verify_unknown',
  'rollback_verified',
  'rollback_failed',
  'rollback_verify_failed',
  'rollback_verify_unknown',
  'cancelled',
]);

function nowIso() {
  return new Date().toISOString();
}

function clone(value) {
  return structuredClone(value);
}

function assertState(record, allowed, action) {
  if (!allowed.includes(record.state)) {
    throw new Error(`${action} cannot run for ${record.operation_id} in state ${record.state}`);
  }
}

function receiptRef(receipt, fields) {
  if (!receipt || typeof receipt !== 'object') return null;
  for (const field of fields) {
    if (typeof receipt[field] === 'string' && receipt[field]) return receipt[field];
  }
  return null;
}

function receiptRefs(receipt, fields) {
  if (!receipt || typeof receipt !== 'object') return {};
  return Object.fromEntries(
    fields
      .filter((field) => typeof receipt[field] === 'string' && receipt[field])
      .map((field) => [field, receipt[field]])
  );
}

function durableEvidence(evidence) {
  const refs = receiptRefs(evidence, [
    'code',
    'audit_id',
    'snapshot_id',
    'pre_image_ref',
    'compensation_receipt',
  ]);
  return Object.keys(refs).length ? refs : null;
}
export class ExecutionCoordinator {
  constructor({ plan, ledger = null } = {}) {
    this.plan = normalizeExecutionPlan(plan);
    this.ledger = ledger;
    this.records = new Map();
    for (const operation of this.plan.operations) {
      this.records.set(operation.operation_id, {
        ...clone(operation),
        state: 'admitted',
        applied_receipt: null,
        verification: null,
        rollback_receipt: null,
        tainted_by: [],
        updated_at: nowIso(),
      });
    }
    this._persist();
  }

  get executionId() {
    return this.plan.execution_id;
  }

  get(operationId) {
    const record = this.records.get(operationId);
    if (!record) throw new Error(`unknown operation_id: ${operationId}`);
    return record;
  }
  speculativeDepth() {
    let count = 0;
    for (const record of this.records.values()) {
      if (SPECULATIVE_STATES.has(record.state)) count += 1;
    }
    return count;
  }

  dependenciesSatisfied(operationId) {
    const record = this.get(operationId);
    for (const dependencyId of record.depends_on) {
      const dependency = this.get(dependencyId);
      if (record.dependency_requirement === 'verified') {
        if (dependency.state !== 'verified') return false;
      } else if (!APPLIED_STATES.has(dependency.state)) {
        return false;
      }
    }
    return true;
  }

  canDispatch(operationId) {
    const record = this.get(operationId);
    if (record.state !== 'admitted' || !this.dependenciesSatisfied(operationId)) return false;
    if (this.speculativeDepth() >= this.plan.max_speculative_depth) return false;
    return true;
  }

  ready() {
    return this.plan.operations
      .map((item) => item.operation_id)
      .filter((id) => this.canDispatch(id));
  }
  dispatch(operationId) {
    const record = this.get(operationId);
    if (!this.canDispatch(operationId))
      throw new Error(`operation ${operationId} is not dispatchable`);
    record.state = 'dispatched';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  failApply(operationId, { knownNotApplied = false, reason = null, evidence = null } = {}) {
    const record = this.get(operationId);
    assertState(record, ['dispatched', 'tainted'], 'failApply');
    record.apply_failure = {
      known_not_applied: Boolean(knownNotApplied),
      reason: typeof reason === 'string' && reason ? reason : null,
      evidence: evidence == null ? null : durableEvidence(evidence),
      failed_at: nowIso(),
    };
    record.state = knownNotApplied ? 'apply_failed' : 'apply_unknown';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  applied(operationId, receipt = {}) {
    const record = this.get(operationId);
    assertState(record, ['dispatched', 'tainted'], 'applied');
    const remainTainted = record.state === 'tainted';
    if (record.side_effect.class === 'reversible') {
      const preImage = receiptRef(receipt, ['snapshot_id', 'pre_image_ref']);
      if (!preImage)
        throw new Error(
          `reversible operation ${operationId} requires snapshot_id or pre_image_ref`
        );
    }
    if (record.side_effect.class === 'compensatable' && !record.rollback.compensation_action) {
      throw new Error(`compensatable operation ${operationId} requires compensation_action`);
    }
    record.applied_receipt = receiptRefs(receipt, ['snapshot_id', 'pre_image_ref', 'audit_id']);
    record.state = remainTainted ? 'tainted' : 'applied';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  startVerification(operationId) {
    const record = this.get(operationId);
    assertState(record, ['applied'], 'startVerification');
    record.state = 'verifying';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }
  completeVerification(operationId, { ok, evidence = null, reason = null } = {}) {
    const record = this.get(operationId);
    assertState(record, ['applied', 'verifying'], 'completeVerification');
    record.verification = {
      ok: Boolean(ok),
      evidence: evidence == null ? null : durableEvidence(evidence),
      reason: typeof reason === 'string' && reason ? reason : null,
      verified_at: nowIso(),
    };
    record.state = ok ? 'verified' : 'verify_failed';
    record.updated_at = nowIso();
    if (!ok) this._taintDescendants(operationId);
    this._persist();
    return clone(record);
  }

  markVerificationUnknown(operationId, { evidence = null, reason = null } = {}) {
    const record = this.get(operationId);
    assertState(record, ['applied', 'verifying'], 'markVerificationUnknown');
    record.verification = {
      ok: null,
      unknown: true,
      evidence: evidence == null ? null : durableEvidence(evidence),
      reason: typeof reason === 'string' && reason ? reason : null,
      verified_at: nowIso(),
    };
    record.state = 'verify_unknown';
    record.updated_at = nowIso();
    this._taintDescendants(operationId);
    this._persist();
    return clone(record);
  }

  startRollback(operationId) {
    const record = this.get(operationId);
    if (record.side_effect.class === 'irreversible') {
      throw new Error(`irreversible operation ${operationId} cannot be rolled back automatically`);
    }
    assertState(record, ['verify_failed', 'tainted'], 'startRollback');
    if (record.state === 'tainted' && !record.applied_receipt) {
      throw new Error(
        `tainted operation ${operationId} was never applied and must be cancelled, not rolled back`
      );
    }
    record.state = 'rolling_back';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  completeRollback(operationId, receipt = {}) {
    const record = this.get(operationId);
    assertState(record, ['rolling_back'], 'completeRollback');
    if (
      !receiptRef(receipt, ['snapshot_id', 'pre_image_ref', 'compensation_receipt', 'audit_id'])
    ) {
      throw new Error(`rollback for ${operationId} requires a durable receipt reference`);
    }
    record.rollback_receipt = receiptRefs(receipt, [
      'snapshot_id',
      'pre_image_ref',
      'compensation_receipt',
      'audit_id',
    ]);
    record.state = 'rolled_back';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }
  failRollback(operationId, { unknown = true, reason = null, evidence = null } = {}) {
    const record = this.get(operationId);
    assertState(record, ['rolling_back'], 'failRollback');
    record.rollback_failure = {
      unknown: Boolean(unknown),
      reason: typeof reason === 'string' && reason ? reason : null,
      evidence: evidence == null ? null : durableEvidence(evidence),
      failed_at: nowIso(),
    };
    record.state = 'rollback_failed';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  failRollbackVerification(operationId, { unknown = false, reason = null, evidence = null } = {}) {
    const record = this.get(operationId);
    assertState(record, ['rolled_back'], 'failRollbackVerification');
    record.rollback_verification = {
      ok: false,
      unknown: Boolean(unknown),
      reason: typeof reason === 'string' && reason ? reason : null,
      evidence: evidence == null ? null : durableEvidence(evidence),
      verified_at: nowIso(),
    };
    record.state = unknown ? 'rollback_verify_unknown' : 'rollback_verify_failed';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  verifyRollback(operationId, { ok, evidence = null } = {}) {
    const record = this.get(operationId);
    assertState(record, ['rolled_back'], 'verifyRollback');
    if (!ok) throw new Error(`rollback verification failed for ${operationId}`);
    record.rollback_verification = {
      ok: true,
      evidence: evidence == null ? null : durableEvidence(evidence),
      verified_at: nowIso(),
    };
    record.state = 'rollback_verified';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  cancel(operationId) {
    const record = this.get(operationId);
    if (TERMINAL_RECOVERY_STATES.has(record.state) || record.state === 'verified')
      return clone(record);
    const unappliedTaint = record.state === 'tainted' && !record.applied_receipt;
    if (!['admitted', 'dispatched'].includes(record.state) && !unappliedTaint) {
      throw new Error(
        `operation ${operationId} requires rollback/compensation instead of cancellation`
      );
    }
    record.state = 'cancelled';
    record.updated_at = nowIso();
    this._persist();
    return clone(record);
  }

  _taintDescendants(failedId) {
    const queue = [failedId];
    const seen = new Set(queue);
    while (queue.length) {
      const parent = queue.shift();
      for (const record of this.records.values()) {
        if (!record.depends_on.includes(parent) || seen.has(record.operation_id)) continue;
        seen.add(record.operation_id);
        queue.push(record.operation_id);
        // `verified` is intentionally not terminal for causal invalidation. A descendant
        // may verify while an applied-only ancestor is still unverified; if that ancestor
        // later fails verification, the descendant must recover even after local success.
        if (TERMINAL_RECOVERY_STATES.has(record.state) || record.state === 'cancelled') continue;
        record.tainted_by = [...new Set([...(record.tainted_by || []), failedId])];
        record.updated_at = nowIso();
        // A second failing ancestor may be discovered while this descendant is already
        // being recovered for the first one. Preserve rollback state so the in-flight
        // receipt/verifier can complete; the additional cause is still recorded above.
        if (ACTIVE_RECOVERY_STATES.has(record.state)) continue;
        record.state = 'tainted';
      }
    }
  }
  snapshot() {
    const operations = this.plan.operations.map((item) => clone(this.get(item.operation_id)));
    const counts = Object.fromEntries(OPERATION_STATES.map((state) => [state, 0]));
    for (const operation of operations)
      counts[operation.state] = (counts[operation.state] || 0) + 1;
    return {
      schema_version: 1,
      execution_id: this.executionId,
      max_speculative_depth: this.plan.max_speculative_depth,
      speculative_depth: this.speculativeDepth(),
      counts,
      operations,
      updated_at: nowIso(),
    };
  }

  _persist() {
    if (this.ledger) this.ledger.save(this.snapshot());
  }
}
