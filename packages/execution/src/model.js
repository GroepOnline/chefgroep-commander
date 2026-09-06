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

const ROLLBACK_MODE_BY_EFFECT = Object.freeze({
  reversible: 'pre_image',
  compensatable: 'compensation',
  irreversible: 'none',
});

function optionalString(value) {
  return typeof value === 'string' && value ? value : null;
}

function assertReversibleRollback(mode) {
  if (mode !== 'pre_image') {
    throw new InvalidExecutionError('reversible operations require rollback.mode=pre_image');
  }
}

function assertCompensatableRollback(mode, compensationAction) {
  if (mode !== 'compensation') {
    throw new InvalidExecutionError('compensatable operations require rollback.mode=compensation');
  }
  if (!compensationAction) {
    throw new InvalidExecutionError(
      'compensatable operations require rollback.compensation_action'
    );
  }
}

function assertIrreversibleRollback(mode) {
  if (mode !== 'none') {
    throw new InvalidExecutionError('irreversible operations require rollback.mode=none');
  }
}

const ROLLBACK_VALIDATORS = Object.freeze({
  reversible: (mode) => assertReversibleRollback(mode),
  compensatable: (mode, action) => assertCompensatableRollback(mode, action),
  irreversible: (mode) => assertIrreversibleRollback(mode),
});

function normalizeRollback(raw, effectClass) {
  const rollback = raw && typeof raw === 'object' ? raw : {};
  const mode = rollback.mode ?? ROLLBACK_MODE_BY_EFFECT[effectClass];
  const compensationAction = optionalString(rollback.compensation_action);
  ROLLBACK_VALIDATORS[effectClass](mode, compensationAction);
  return { mode, compensation_action: compensationAction };
}

function normalizeEffectClass(sideEffect) {
  const effectClass = sideEffect?.class;
  if (!SIDE_EFFECT_CLASSES.includes(effectClass)) {
    throw new InvalidExecutionError(
      `side_effect.class must be one of: ${SIDE_EFFECT_CLASSES.join(', ')}`
    );
  }
  return effectClass;
}

function normalizeDependencyRequirement(value, speculativeAllowed) {
  const dependencyRequirement = value ?? (speculativeAllowed ? 'applied' : 'verified');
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
  return dependencyRequirement;
}

function normalizeOperationId(value) {
  return typeof value === 'string' && value ? value : newId('op');
}

function normalizeTarget(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
}

function assertOperationInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidExecutionError('operation must be an object');
  }
}

function assertNoSelfDependency(operationId, dependsOn) {
  if (dependsOn.includes(operationId)) {
    throw new InvalidExecutionError(`operation ${operationId} cannot depend on itself`);
  }
}

function normalizeVerificationTimeout(input) {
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
  return verificationTimeout;
}

export function normalizeOperation(input = {}) {
  assertOperationInput(input);
  const effectClass = normalizeEffectClass(input.side_effect);
  const speculativeAllowed =
    effectClass !== 'irreversible' && input.side_effect?.speculative_allowed !== false;
  const dependencyRequirement = normalizeDependencyRequirement(
    input.dependency_requirement,
    speculativeAllowed
  );
  const operationId = normalizeOperationId(input.operation_id);
  const dependsOn = normalizeStringList(input.depends_on, 'depends_on');
  assertNoSelfDependency(operationId, dependsOn);
  const verificationTimeout = normalizeVerificationTimeout(input);
  return {
    operation_id: operationId,
    action: requiredString(input.action, 'action'),
    target: normalizeTarget(input.target),
    depends_on: dependsOn,
    dependency_requirement: dependencyRequirement,
    side_effect: { class: effectClass, speculative_allowed: speculativeAllowed },
    rollback: normalizeRollback(input.rollback, effectClass),
    verifier: optionalString(input.verifier),
    verification_policy: { timeout_ms: verificationTimeout },
    input_ref: optionalString(input.input_ref),
    idempotency_key: optionalString(input.idempotency_key),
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
