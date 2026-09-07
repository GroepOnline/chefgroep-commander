import { canonicalize, sha256hex } from './canonical.js';
import { createRequestIdentity } from './request-identity.js';

const PLANES = new Set(['public', 'internal', 'machine', 'local', 'external']);
const DECISIONS = new Set(['allow', 'deny']);
const SECRET_KEYS = /^(?:value|token|secret|password|api[_-]?key|authorization|private[_-]?key)$/i;

export class ExecutionIdentityError extends Error {
  constructor(message, code = 'INVALID_EXECUTION_IDENTITY') {
    super(message);
    this.name = 'ExecutionIdentityError';
    this.code = code;
  }
}

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ExecutionIdentityError(`${name} must be an object`);
  }
  return value;
}

function exactKeys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new ExecutionIdentityError(`${name}.${key} is not allowed`);
  }
}

function token(value, name, { nullable = false, max = 256 } = {}) {
  if (value == null || value === '') {
    if (nullable) return null;
    throw new ExecutionIdentityError(`${name} is required`);
  }
  if (typeof value !== 'string') throw new ExecutionIdentityError(`${name} must be a string`);
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u001f\u007f\s]/.test(text)) {
    throw new ExecutionIdentityError(
      `${name} must be a non-whitespace token up to ${max} characters`
    );
  }
  return text;
}

function text(value, name, { nullable = false, max = 512 } = {}) {
  if (value == null || value === '') {
    if (nullable) return null;
    throw new ExecutionIdentityError(`${name} is required`);
  }
  if (typeof value !== 'string') throw new ExecutionIdentityError(`${name} must be a string`);
  const out = value.trim();
  if (!out || out.length > max || /[\u0000-\u001f\u007f]/.test(out)) {
    throw new ExecutionIdentityError(`${name} must be printable text up to ${max} characters`);
  }
  return out;
}

function optionalTimestamp(value, name) {
  if (value == null || value === '') return null;
  const out = text(value, name, { max: 64 });
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(out) ||
    Number.isNaN(Date.parse(out))
  ) {
    throw new ExecutionIdentityError(`${name} must be an ISO timestamp`);
  }
  const [year, month, day] = out.slice(0, 10).split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > days[month - 1] || out.slice(11, 13) === '24') {
    throw new ExecutionIdentityError(`${name} must be a valid calendar timestamp`);
  }
  return out;
}

function stringSet(values, name, { maxItems = 64 } = {}) {
  if (values == null) return [];
  if (!Array.isArray(values)) throw new ExecutionIdentityError(`${name} must be an array`);
  if (values.length > maxItems)
    throw new ExecutionIdentityError(`${name} exceeds ${maxItems} items`);
  return [
    ...new Set(values.map((value, index) => text(value, `${name}[${index}]`, { max: 256 }))),
  ].sort();
}

function normalizePrincipal(raw) {
  const value = object(raw, 'principal');
  exactKeys(value, new Set(['id', 'kind']), 'principal');
  return Object.freeze({
    id: token(value.id, 'principal.id'),
    kind: token(value.kind, 'principal.kind', { max: 64 }),
  });
}

function normalizeAuthentication(raw) {
  const value = object(raw, 'authentication');
  exactKeys(value, new Set(['issuer', 'plane', 'subject', 'audience', 'method']), 'authentication');
  const plane = token(value.plane, 'authentication.plane', { max: 32 });
  if (!PLANES.has(plane))
    throw new ExecutionIdentityError(`unsupported authentication.plane ${plane}`);
  return Object.freeze({
    issuer: text(value.issuer, 'authentication.issuer'),
    plane,
    subject: token(value.subject, 'authentication.subject', { nullable: true }),
    audience: Object.freeze(stringSet(value.audience, 'authentication.audience', { maxItems: 16 })),
    method: token(value.method, 'authentication.method', { nullable: true, max: 64 }),
  });
}

function normalizeScope(raw = {}) {
  const value = object(raw, 'scope');
  exactKeys(value, new Set(['tenant_id', 'namespace_id']), 'scope');
  return Object.freeze({
    tenant_id: token(value.tenant_id, 'scope.tenant_id', { nullable: true }),
    namespace_id: token(value.namespace_id, 'scope.namespace_id', { nullable: true }),
  });
}

function normalizeAuthorization(raw) {
  const value = object(raw, 'authorization');
  exactKeys(
    value,
    new Set(['decision', 'policy_class', 'policy_id', 'decision_id', 'capabilities']),
    'authorization'
  );
  const decision = token(value.decision, 'authorization.decision', { max: 16 });
  if (!DECISIONS.has(decision))
    throw new ExecutionIdentityError(`unsupported authorization.decision ${decision}`);
  return Object.freeze({
    decision,
    policy_class: token(value.policy_class, 'authorization.policy_class', {
      nullable: true,
      max: 64,
    }),
    policy_id: token(value.policy_id, 'authorization.policy_id', { nullable: true }),
    decision_id: token(value.decision_id, 'authorization.decision_id', { nullable: true }),
    capabilities: Object.freeze(stringSet(value.capabilities, 'authorization.capabilities')),
  });
}

function normalizeCredential(raw = {}) {
  const value = object(raw, 'credential');
  for (const key of Object.keys(value)) {
    if (SECRET_KEYS.test(key))
      throw new ExecutionIdentityError(
        `credential.${key} must never contain credential material`,
        'SECRET_MATERIAL_FORBIDDEN'
      );
  }
  exactKeys(
    value,
    new Set(['credential_id', 'grant_id', 'expires_at', 'revocation_ref']),
    'credential'
  );
  return Object.freeze({
    credential_id: token(value.credential_id, 'credential.credential_id', { nullable: true }),
    grant_id: token(value.grant_id, 'credential.grant_id', { nullable: true }),
    expires_at: optionalTimestamp(value.expires_at, 'credential.expires_at'),
    revocation_ref: text(value.revocation_ref, 'credential.revocation_ref', {
      nullable: true,
      max: 1024,
    }),
  });
}

function normalizeRequest(raw, randomUUID) {
  const value = object(raw, 'request');
  exactKeys(
    value,
    new Set([
      'request_id',
      'trace_id',
      'idempotency_key',
      'parent_request_id',
      'audit_correlation_id',
    ]),
    'request'
  );
  const request = createRequestIdentity(value, { randomUUID });
  if (
    typeof request.request_id !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(request.request_id)
  ) {
    throw new ExecutionIdentityError('request.request_id must be a safe identifier');
  }
  return request;
}

export function createExecutionIdentityEnvelope(input = {}, { randomUUID } = {}) {
  const value = object(input, 'execution_identity');
  exactKeys(
    value,
    new Set([
      'schema_version',
      'principal',
      'authentication',
      'scope',
      'authorization',
      'credential',
      'request',
    ]),
    'execution_identity'
  );
  if (value.schema_version !== undefined && value.schema_version !== 1) {
    throw new ExecutionIdentityError('unsupported execution_identity.schema_version');
  }
  if (!value.principal) throw new ExecutionIdentityError('principal is required');
  if (!value.authentication) throw new ExecutionIdentityError('authentication is required');
  if (!value.authorization) throw new ExecutionIdentityError('authorization is required');
  return Object.freeze({
    schema_version: 1,
    principal: normalizePrincipal(value.principal),
    authentication: normalizeAuthentication(value.authentication),
    scope: normalizeScope(value.scope ?? {}),
    authorization: normalizeAuthorization(value.authorization),
    credential: normalizeCredential(value.credential ?? {}),
    request: normalizeRequest(value.request ?? {}, randomUUID),
  });
}

export function executionIdentityDigest(envelope) {
  if (!envelope?.request?.request_id) {
    throw new ExecutionIdentityError('request.request_id is required for a stable digest');
  }
  const normalized = createExecutionIdentityEnvelope(envelope, {
    randomUUID: () => envelope?.request?.request_id,
  });
  return sha256hex(canonicalize(normalized));
}

export const EXECUTION_IDENTITY_PLANES = Object.freeze([...PLANES]);
export const EXECUTION_AUTHORIZATION_DECISIONS = Object.freeze([...DECISIONS]);
