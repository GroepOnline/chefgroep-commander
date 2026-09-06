import { newId } from '../../protocol/src/index.js';

export const SIDE_EFFECT_CLASSES = Object.freeze(['reversible', 'compensatable', 'irreversible']);

export const DEPENDENCY_REQUIREMENTS = Object.freeze(['applied', 'verified']);
export const DEFAULT_MAX_SPECULATIVE_DEPTH = 5;
export const MAX_SPECULATIVE_DEPTH = 32;
export const DEFAULT_VERIFICATION_TIMEOUT_MS = 30_000;
export const MAX_VERIFICATION_TIMEOUT_MS = 5 * 60 * 1000;

export const OPERATION_STATES = Object.freeze([
  'admitted',
  'dispatched',
  'apply_failed',
  'apply_unknown',
  'applied',
  'verifying',
  'verified',
  'verify_failed',
  'verify_unknown',
  'tainted',
  'rolling_back',
  'rolled_back',
  'rollback_failed',
  'rollback_verified',
  'rollback_verify_failed',
  'rollback_verify_unknown',
  'cancelled',
]);

export class InvalidExecutionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidExecutionError';
  }
}
function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InvalidExecutionError(`${field} is required`);
  }
  return value.trim();
}

function normalizeStringList(value, field) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item)) {
    throw new InvalidExecutionError(`${field} must be an array of non-empty strings`);
  }
  return [...new Set(value)];
}

function normalizeRollback(raw, effectClass) {
  const rollback = raw && typeof raw === 'object' ? raw : {};
  const mode =
    rollback.mode ??
    (effectClass === 'reversible'
      ? 'pre_image'
      : effectClass === 'compensatable'
        ? 'compensation'
        : 'none');
  if (effectClass === 'reversible' && mode !== 'pre_image') {
    throw new InvalidExecutionError('reversible operations require rollback.mode=pre_image');
  }
  if (effectClass === 'compensatable' && mode !== 'compensation') {
    throw new InvalidExecutionError('compensatable operations require rollback.mode=compensation');
  }
  if (
    effectClass === 'compensatable' &&
    (typeof rollback.compensation_action !== 'string' || !rollback.compensation_action)
  ) {
    throw new InvalidExecutionError(
      'compensatable operations require rollback.compensation_action'
    );
  }
  if (effectClass === 'irreversible' && mode !== 'none') {
    throw new InvalidExecutionError('irreversible operations require rollback.mode=none');
  }
  return {
    mode,
    compensation_action:
      typeof rollback.compensation_action === 'string' && rollback.compensation_action
        ? rollback.compensation_action
        : null,
  };
}

export function normalizeOperation(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidExecutionError('operation must be an object');
  }
  const effectClass = input.side_effect?.class;
  if (!SIDE_EFFECT_CLASSES.includes(effectClass)) {
    throw new InvalidExecutionError(
      `side_effect.class must be one of: ${SIDE_EFFECT_CLASSES.join(', ')}`
    );
  }
  const speculativeAllowed =
    effectClass !== 'irreversible' && input.side_effect?.speculative_allowed !== false;
  const dependencyRequirement =
    input.dependency_requirement ?? (speculativeAllowed ? 'applied' : 'verified');
  if (!DEPENDENCY_REQUIREMENTS.includes(dependencyRequirement)) {
    throw new InvalidExecutionError(
      `dependency_requirement must be one of: ${DEPENDENCY_REQUIREMENTS.join(', ')}`
    );
  }
  if (!speculativeAllowed && dependencyRequirement !== 'verified') {
    throw new InvalidExecutionError(
      'non-speculative operations require dependency_requirement=verified'
    );
  }
  const operationId =
    typeof input.operation_id === 'string' && input.operation_id ? input.operation_id : newId('op');
  const dependsOn = normalizeStringList(input.depends_on, 'depends_on');
  if (dependsOn.includes(operationId))
    throw new InvalidExecutionError(`operation ${operationId} cannot depend on itself`);
  const target =
    input.target && typeof input.target === 'object' && !Array.isArray(input.target)
      ? { ...input.target }
      : null;
  const verificationTimeout =
    input.verification?.timeout_ms ??
    input.verification_timeout_ms ??
    DEFAULT_VERIFICATION_TIMEOUT_MS;
  if (
    !Number.isInteger(verificationTimeout) ||
    verificationTimeout < 1 ||
    verificationTimeout > MAX_VERIFICATION_TIMEOUT_MS
  ) {
    throw new InvalidExecutionError(
      `verification.timeout_ms must be between 1 and ${MAX_VERIFICATION_TIMEOUT_MS}`
    );
  }
  return {
    operation_id: operationId,
    action: requiredString(input.action, 'action'),
    target,
    depends_on: dependsOn,
    dependency_requirement: dependencyRequirement,
    side_effect: {
      class: effectClass,
      speculative_allowed: speculativeAllowed,
    },
    rollback: normalizeRollback(input.rollback, effectClass),
    verifier: typeof input.verifier === 'string' && input.verifier ? input.verifier : null,
    verification_policy: { timeout_ms: verificationTimeout },
    input_ref: typeof input.input_ref === 'string' && input.input_ref ? input.input_ref : null,
    idempotency_key:
      typeof input.idempotency_key === 'string' && input.idempotency_key
        ? input.idempotency_key
        : null,
  };
}

function assertDag(operations) {
  const byId = new Map(operations.map((operation) => [operation.operation_id, operation]));
  if (byId.size !== operations.length)
    throw new InvalidExecutionError('operation_id values must be unique');
  for (const operation of operations) {
    for (const dependency of operation.depends_on) {
      if (!byId.has(dependency))
        throw new InvalidExecutionError(
          `operation ${operation.operation_id} depends on unknown operation ${dependency}`
        );
    }
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new InvalidExecutionError(`dependency cycle detected at ${id}`);
    visiting.add(id);
    for (const dependency of byId.get(id).depends_on) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const operation of operations) visit(operation.operation_id);
}

export function normalizeExecutionPlan(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidExecutionError('execution plan must be an object');
  }
  if (!Array.isArray(input.operations) || input.operations.length === 0) {
    throw new InvalidExecutionError('execution plan requires at least one operation');
  }
  const maxDepth = input.max_speculative_depth ?? DEFAULT_MAX_SPECULATIVE_DEPTH;
  if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_SPECULATIVE_DEPTH) {
    throw new InvalidExecutionError(
      `max_speculative_depth must be between 1 and ${MAX_SPECULATIVE_DEPTH}`
    );
  }
  const operations = input.operations.map(normalizeOperation);
  assertDag(operations);
  return {
    execution_id:
      typeof input.execution_id === 'string' && input.execution_id
        ? input.execution_id
        : newId('exec'),
    max_speculative_depth: maxDepth,
    operations,
  };
}
