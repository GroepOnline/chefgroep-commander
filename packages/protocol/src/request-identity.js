import crypto from 'node:crypto';
import { canonicalize, sha256hex } from './canonical.js';

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const IDENTITY_KEYS = new Set([
  'request_id', 'trace_id', 'idempotency_key', 'parent_request_id', 'audit_correlation_id',
]);
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class RequestIdentityError extends Error {
  constructor(message, code = 'INVALID_REQUEST_IDENTITY') {
    super(message);
    this.name = 'RequestIdentityError';
    this.code = code;
  }
}

function optionalId(name, value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new RequestIdentityError(`${name} must be 1-128 safe identifier characters`);
  }
  return value;
}

export function createRequestIdentity(input = {}, { randomUUID = crypto.randomUUID } = {}) {
  const requestId = optionalId('request_id', input.request_id) || randomUUID();
  return Object.freeze({
    request_id: requestId,
    trace_id: optionalId('trace_id', input.trace_id),
    idempotency_key: optionalId('idempotency_key', input.idempotency_key),
    parent_request_id: optionalId('parent_request_id', input.parent_request_id),
    audit_correlation_id: optionalId('audit_correlation_id', input.audit_correlation_id),
  });
}

export function idempotencyIdentity(identity) {
  if (!identity?.request_id) throw new RequestIdentityError('request_id is required');
  return identity.idempotency_key
    ? `idempotency:${identity.idempotency_key}`
    : `request:${identity.request_id}`;
}

export function requestFingerprint(toolName, args = {}) {
  if (typeof toolName !== 'string' || !toolName) {
    throw new RequestIdentityError('tool name is required for request fingerprint');
  }
  const semanticEntries = [];
  for (const [key, value] of Object.entries(args || {})) {
    if (!IDENTITY_KEYS.has(key) && !FORBIDDEN_OBJECT_KEYS.has(key)) {
      semanticEntries.push([key, value]);
    }
  }
  const semanticArgs = Object.fromEntries(semanticEntries);
  return sha256hex(canonicalize({ tool: toolName, arguments: semanticArgs }));
}
