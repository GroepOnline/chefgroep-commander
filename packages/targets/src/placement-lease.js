import crypto from 'node:crypto';

const ID_RE = /^[A-Za-z][A-Za-z0-9._:/-]{0,255}$/;
/** Double-lease protection is single-process: every resolver must share this table. */
const DEFAULT_TTL_MS = 60_000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;

export class TargetLeaseError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'TargetLeaseError';
    this.code = code;
  }
}

function validateId(name, value) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new TargetLeaseError(`${name} is invalid`, 'LEASE_INVALID');
  }
  return value;
}

function validateTtl(ttlMs) {
  if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) {
    throw new TargetLeaseError(`ttl_ms must be an integer between 1 and ${MAX_TTL_MS}`, 'LEASE_INVALID');
  }
  return ttlMs;
}

function validateCapacity(capacity) {
  if (!Number.isInteger(capacity) || capacity < 1) {
    throw new TargetLeaseError('capacity must be a positive integer', 'LEASE_INVALID');
  }
  return capacity;
}

function frozenLease(lease) {
  return Object.freeze({ ...lease });
}

export class TargetLeaseTable {
  #leases = new Map();
  #byTarget = new Map();
  #placementRequests = new Map();
  #defaultTtlMs;
  #now;

  constructor({ defaultTtlMs = DEFAULT_TTL_MS, now = Date.now } = {}) {
    if (typeof now !== 'function') throw new TargetLeaseError('now must be a function', 'LEASE_INVALID');
    this.#defaultTtlMs = validateTtl(defaultTtlMs);
    this.#now = now;
  }

  get defaultTtlMs() {
    return this.#defaultTtlMs;
  }

  #forget(leaseId, targetId) {
    this.#leases.delete(leaseId);
    this.#placementRequests.delete(leaseId);
    const held = this.#byTarget.get(targetId);
    if (!held) return;
    held.delete(leaseId);
    if (held.size === 0) this.#byTarget.delete(targetId);
  }

  reap() {
    const now = this.#now();
    const expired = [];
    for (const [leaseId, lease] of this.#leases) {
      if (lease.expires_at_ms > now) continue;
      expired.push(frozenLease(lease));
      this.#forget(leaseId, lease.target_id);
    }
    return expired;
  }

  activeFor(target_id) {
    validateId('target_id', target_id);
    this.reap();
    return this.#byTarget.get(target_id)?.size ?? 0;
  }

  heldBy(target_id, holder_id) {
    validateId('target_id', target_id);
    validateId('holder_id', holder_id);
    this.reap();
    for (const leaseId of this.#byTarget.get(target_id) ?? []) {
      const lease = this.#leases.get(leaseId);
      if (lease.holder_id === holder_id) return frozenLease(lease);
    }
    return null;
  }

  acquire({ target_id, holder_id, capacity = 1, ttl_ms = this.#defaultTtlMs, placement_request = null } = {}) {
    validateId('target_id', target_id);
    validateId('holder_id', holder_id);
    validateCapacity(capacity);
    validateTtl(ttl_ms);
    const existing = this.heldBy(target_id, holder_id);
    if (existing) return existing;
    const held = this.#byTarget.get(target_id) ?? new Set();
    if (held.size >= capacity) {
      throw new TargetLeaseError(`target ${target_id} is at lease capacity ${capacity}`, 'LEASE_CONFLICT');
    }
    const placementRequest = structuredClone(placement_request);
    const now = this.#now();
    const lease = {
      lease_id: `tlease_${crypto.randomBytes(16).toString('hex')}`,
      target_id,
      holder_id,
      acquired_at_ms: now,
      expires_at_ms: now + ttl_ms,
      revision: 1,
    };
    this.#leases.set(lease.lease_id, lease);
    if (placementRequest !== null) this.#placementRequests.set(lease.lease_id, placementRequest);
    held.add(lease.lease_id);
    this.#byTarget.set(target_id, held);
    return frozenLease(lease);
  }

  placementRequestFor(lease_id) {
    validateId('lease_id', lease_id);
    this.reap();
    // Keep the original request shared by resolvers without exposing mutable lease state.
    return structuredClone(this.#placementRequests.get(lease_id) ?? null);
  }

  renew({ lease_id, holder_id, ttl_ms = this.#defaultTtlMs } = {}) {
    validateId('lease_id', lease_id);
    validateId('holder_id', holder_id);
    validateTtl(ttl_ms);
    this.reap();
    const lease = this.#leases.get(lease_id);
    if (!lease) throw new TargetLeaseError('lease is expired or unknown', 'LEASE_EXPIRED');
    if (lease.holder_id !== holder_id) throw new TargetLeaseError('lease holder mismatch', 'LEASE_HOLDER_MISMATCH');
    lease.expires_at_ms = this.#now() + ttl_ms;
    lease.revision += 1;
    return frozenLease(lease);
  }

  release({ lease_id, holder_id = null } = {}) {
    validateId('lease_id', lease_id);
    if (holder_id !== null) validateId('holder_id', holder_id);
    this.reap();
    const lease = this.#leases.get(lease_id);
    if (!lease) return Object.freeze({ released: false, lease: null });
    if (holder_id !== null && lease.holder_id !== holder_id) {
      throw new TargetLeaseError('lease holder mismatch', 'LEASE_HOLDER_MISMATCH');
    }
    this.#forget(lease_id, lease.target_id);
    return Object.freeze({ released: true, lease: frozenLease(lease) });
  }

  get(lease_id) {
    validateId('lease_id', lease_id);
    this.reap();
    const lease = this.#leases.get(lease_id);
    return lease ? frozenLease(lease) : null;
  }

  list() {
    this.reap();
    return [...this.#leases.values()]
      .map(frozenLease)
      .sort((a, b) => a.target_id.localeCompare(b.target_id) || a.lease_id.localeCompare(b.lease_id));
  }
}

export const PLACEMENT_DEFAULT_LEASE_TTL_MS = DEFAULT_TTL_MS;
export const PLACEMENT_MAX_LEASE_TTL_MS = MAX_TTL_MS;
