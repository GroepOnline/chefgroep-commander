import { TargetLeaseError, TargetLeaseTable } from './placement-lease.js';

const ID_RE = /^[A-Za-z][A-Za-z0-9._:/-]{0,255}$/;
const DEFAULT_CAPABILITY_MAX_AGE_MS = 5 * 60 * 1000;

export const PLACEMENT_CLASSES = Object.freeze(['persistent', 'warm', 'ephemeral']);
export const PLACEMENT_LIFECYCLES = Object.freeze(['persistent', 'ephemeral']);
export const TARGET_STATES = Object.freeze(['ready', 'draining', 'stopped', 'unknown']);
export const CAPABILITY_STATES = Object.freeze(['fresh', 'stale', 'unknown']);
export const ISOLATION_LEVELS = Object.freeze(['shared', 'isolated', 'vm']);

const CLASS_LIFECYCLE = Object.freeze({ persistent: 'persistent', warm: 'ephemeral', ephemeral: 'ephemeral' });
const CLASS_PREFERENCE = Object.freeze(['persistent', 'warm', 'ephemeral']);
const REQUIREMENT_FIELDS = Object.freeze(['os', 'arch', 'isolation', 'min_memory_mb', 'lifecycle']);

export class PlacementError extends Error {
  constructor(message, code, { reason = null, evaluation = null } = {}) {
    super(message);
    this.name = 'PlacementError';
    this.code = code;
    this.reason = reason;
    this.evaluation = evaluation;
  }
}

function invalid(message) {
  return new PlacementError(message, 'PLACEMENT_INVALID');
}

function requireId(name, value) {
  if (typeof value !== 'string' || !ID_RE.test(value)) throw invalid(`${name} is invalid`);
  return value;
}

function requireText(name, value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalid(`${name} must be a non-empty string`);
  }
  return value.trim();
}

function requireEnum(name, value, allowed) {
  if (!allowed.includes(value)) throw invalid(`${name} must be one of ${allowed.join(', ')}`);
  return value;
}

function requirePositiveInt(name, value) {
  if (!Number.isInteger(value) || value <= 0) throw invalid(`${name} must be a positive integer`);
  return value;
}

function normalizeCapabilityList(name, value, { required = false } = {}) {
  if (value == null) {
    if (required) throw invalid(`${name} is required`);
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) throw invalid(`${name} must be an array`);
  if (value.some((entry) => typeof entry !== 'string' || entry.trim().length === 0)) {
    throw invalid(`${name} must contain non-empty capability strings`);
  }
  if (required && value.length === 0) throw invalid(`${name} must not be empty`);
  return Object.freeze([...new Set(value.map((entry) => entry.trim()))].sort());
}

export function intersectCapabilities(policyCapabilities, targetCapabilities) {
  const policy = normalizeCapabilityList('policy capabilities', policyCapabilities);
  const granted = new Set(normalizeCapabilityList('target capabilities', targetCapabilities));
  return Object.freeze(policy.filter((capability) => granted.has(capability)));
}

function normalizeTargetIdentity(input) {
  const target_id = requireId('target_id', input.target_id);
  const placement_class = requireEnum('placement_class', input.placement_class, PLACEMENT_CLASSES);
  const provisioned = placement_class !== 'persistent';
  const device_id = input.device_id == null ? null : requireId('device_id', input.device_id);
  const provider = input.provider == null ? null : requireText('provider', input.provider);
  if (provisioned && (device_id !== null || provider === null)) {
    throw invalid(`${target_id}: ${placement_class} targets require a provider and must not claim a device_id`);
  }
  if (!provisioned && (provider !== null || device_id === null)) {
    throw invalid(`${target_id}: persistent targets require a device_id and are not provider-provisioned`);
  }
  const profile = input.profile == null ? null : requireText('profile', input.profile);
  if (profile !== null && !provisioned) {
    throw invalid(`${target_id}: profile applies only to provider-provisioned targets`);
  }
  return { target_id, placement_class, device_id, provider, profile };
}

function normalizeTargetLeaseShape(input, target_id) {
  const exclusive = input.exclusive !== false;
  const concurrency = input.concurrency == null ? 1 : requirePositiveInt('concurrency', input.concurrency);
  if (exclusive && concurrency !== 1) {
    throw invalid(`${target_id}: exclusive targets cannot declare concurrency above 1`);
  }
  return { exclusive, concurrency };
}

function normalizeTargetCapabilityFreshness(input, target_id) {
  const observedAt = input.capabilities_observed_at_ms;
  if (observedAt != null && !Number.isInteger(observedAt)) {
    throw invalid(`${target_id}: capabilities_observed_at_ms must be an integer`);
  }
  return {
    capabilities: normalizeCapabilityList('capabilities', input.capabilities),
    capability_state:
      input.capability_state == null
        ? 'unknown'
        : requireEnum('capability_state', input.capability_state, CAPABILITY_STATES),
    capabilities_observed_at_ms: observedAt ?? null,
  };
}

export function normalizeTargetRecord(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('target record must be an object');
  }
  const identity = normalizeTargetIdentity(input);
  const lease = normalizeTargetLeaseShape(input, identity.target_id);
  const freshness = normalizeTargetCapabilityFreshness(input, identity.target_id);
  return Object.freeze({
    ...identity,
    lifecycle: CLASS_LIFECYCLE[identity.placement_class],
    os: requireText('os', input.os).toLowerCase(),
    arch: input.arch == null ? null : requireText('arch', input.arch).toLowerCase(),
    isolation: requireEnum('isolation', input.isolation, ISOLATION_LEVELS),
    memory_mb: requirePositiveInt('memory_mb', input.memory_mb),
    state: input.state == null ? 'unknown' : requireEnum('state', input.state, TARGET_STATES),
    ...freshness,
    ...lease,
  });
}

export class TargetInventory {
  #byTargetId = new Map();
  #byDeviceId = new Map();

  constructor(records = []) {
    const list = Array.isArray(records) ? records : records?.targets;
    if (!Array.isArray(list)) throw invalid('inventory requires an array of target records');
    for (const input of list) {
      const target = normalizeTargetRecord(input);
      if (this.#byTargetId.has(target.target_id)) throw invalid(`duplicate target_id ${target.target_id}`);
      this.#byTargetId.set(target.target_id, target);
      if (target.device_id === null) continue;
      if (this.#byDeviceId.has(target.device_id)) throw invalid(`duplicate device_id ${target.device_id}`);
      this.#byDeviceId.set(target.device_id, target);
    }
  }

  list() {
    return [...this.#byTargetId.values()];
  }

  get(target_id) {
    return this.#byTargetId.get(target_id) ?? null;
  }

  byDevice(device_id) {
    return this.#byDeviceId.get(device_id) ?? null;
  }
}

function normalizeRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid('placement request must be an object');
  }
  const request_id = requireId('request_id', input.request_id);
  const holder_id = requireId('holder_id', input.holder_id);
  const capabilities = normalizeCapabilityList('capabilities', input.capabilities, { required: true });
  const required_capabilities = normalizeCapabilityList('required_capabilities', input.required_capabilities);
  const ttl_ms = input.ttl_ms ?? null;
  const declared = REQUIREMENT_FIELDS.filter((field) => input[field] != null);
  if (input.device_id != null) {
    if (declared.length > 0) {
      throw new PlacementError(
        `placement request names device_id and placement requirements (${declared.join(', ')}); an explicit device is never re-placed`,
        'PLACEMENT_REQUEST_AMBIGUOUS',
      );
    }
    return Object.freeze({
      mode: 'explicit',
      request_id,
      holder_id,
      capabilities,
      required_capabilities,
      ttl_ms,
      device_id: requireId('device_id', input.device_id),
    });
  }
  return Object.freeze({
    mode: 'requirements',
    request_id,
    holder_id,
    capabilities,
    required_capabilities,
    ttl_ms,
    device_id: null,
    os: requireText('os', input.os).toLowerCase(),
    arch: input.arch == null ? null : requireText('arch', input.arch).toLowerCase(),
    isolation: requireEnum('isolation', input.isolation, ISOLATION_LEVELS),
    min_memory_mb: requirePositiveInt('min_memory_mb', input.min_memory_mb),
    lifecycle: input.lifecycle == null ? null : requireEnum('lifecycle', input.lifecycle, PLACEMENT_LIFECYCLES),
  });
}

function normalizeInventorySource(inventory) {
  if (Array.isArray(inventory)) return new TargetInventory(inventory);
  if (inventory && typeof inventory.list === 'function') return inventory;
  throw invalid('inventory must be a TargetInventory, an array of target records, or expose list()');
}

function capabilityState(target, now, maxAgeMs) {
  if (target.capability_state !== 'fresh') return target.capability_state;
  if (target.capabilities_observed_at_ms === null) return 'unknown';
  if (target.capabilities_observed_at_ms > now) return 'unknown';
  if (now - target.capabilities_observed_at_ms > maxAgeMs) return 'stale';
  return 'fresh';
}

function meetsRequirements(target, request, allowWarmPool) {
  if (request.lifecycle !== null && target.lifecycle !== request.lifecycle) return 'lifecycle_mismatch';
  if (target.placement_class === 'warm' && !allowWarmPool) return 'warm_pool_disabled';
  if (target.os !== request.os) return 'os_mismatch';
  if (request.arch !== null && target.arch !== request.arch) return 'arch_mismatch';
  if (ISOLATION_LEVELS.indexOf(target.isolation) < ISOLATION_LEVELS.indexOf(request.isolation)) {
    return 'isolation_insufficient';
  }
  if (target.memory_mb < request.min_memory_mb) return 'memory_insufficient';
  return null;
}

function evaluateTarget(target, request, { now, capabilityMaxAgeMs, allowWarmPool }) {
  if (request.mode === 'explicit' && target.device_id !== request.device_id) {
    return { reason: 'device_mismatch', effective_capabilities: null };
  }
  if (target.state !== 'ready') return { reason: `state_${target.state}`, effective_capabilities: null };
  const freshness = capabilityState(target, now, capabilityMaxAgeMs);
  if (freshness !== 'fresh') return { reason: `capability_state_${freshness}`, effective_capabilities: null };
  const unmet = request.mode === 'requirements' ? meetsRequirements(target, request, allowWarmPool) : null;
  if (unmet) return { reason: unmet, effective_capabilities: null };
  const effective_capabilities = intersectCapabilities(request.capabilities, target.capabilities);
  if (effective_capabilities.length === 0) return { reason: 'no_shared_capabilities', effective_capabilities: null };
  if (request.required_capabilities.some((capability) => !effective_capabilities.includes(capability))) {
    return { reason: 'missing_capability', effective_capabilities: null };
  }
  return { reason: null, effective_capabilities };
}

function summarize(considered, rejected) {
  return Object.freeze({
    considered,
    rejected: Object.freeze(Object.fromEntries([...rejected].sort(([a], [b]) => a.localeCompare(b)))),
  });
}

function rankCandidates(candidates) {
  return [...candidates].sort(
    (a, b) =>
      CLASS_PREFERENCE.indexOf(a.target.placement_class) - CLASS_PREFERENCE.indexOf(b.target.placement_class) ||
      a.target.memory_mb - b.target.memory_mb ||
      a.target.target_id.localeCompare(b.target.target_id),
  );
}

function decision(request, target, effective_capabilities, lease, evaluation) {
  return Object.freeze({
    request_id: request.request_id,
    mode: request.mode,
    target_id: target.target_id,
    device_id: target.device_id,
    provider: target.provider,
    profile: target.profile,
    placement_class: target.placement_class,
    lifecycle: target.lifecycle,
    os: target.os,
    arch: target.arch,
    isolation: target.isolation,
    memory_mb: target.memory_mb,
    exclusive: target.exclusive,
    effective_capabilities,
    lease,
    evaluation,
  });
}

export class PlacementResolver {
  #inventory;
  #leases;
  #now;
  #capabilityMaxAgeMs;
  #allowWarmPool;

  constructor({
    inventory,
    leases = null,
    now = Date.now,
    capabilityMaxAgeMs = DEFAULT_CAPABILITY_MAX_AGE_MS,
    allowWarmPool = false,
  } = {}) {
    if (typeof now !== 'function') throw invalid('now must be a function');
    this.#inventory = normalizeInventorySource(inventory);
    this.#now = now;
    this.#capabilityMaxAgeMs = requirePositiveInt('capabilityMaxAgeMs', capabilityMaxAgeMs);
    this.#allowWarmPool = allowWarmPool === true;
    this.#leases = leases ?? new TargetLeaseTable({ now });
  }

  get leases() {
    return this.#leases;
  }

  #snapshot() {
    const targets = new Map();
    const devices = new Map();
    for (const record of this.#inventory.list()) {
      const target = normalizeTargetRecord(record);
      if (targets.has(target.target_id)) throw invalid(`duplicate target_id ${target.target_id}`);
      targets.set(target.target_id, target);
      if (target.device_id === null) continue;
      if (devices.has(target.device_id)) throw invalid(`duplicate device_id ${target.device_id}`);
      devices.set(target.device_id, target);
    }
    return { targets, devices };
  }

  #capacity(target) {
    return target.exclusive ? 1 : target.concurrency;
  }

  #acquire(target, request) {
    return this.#leases.acquire({
      target_id: target.target_id,
      holder_id: request.holder_id,
      capacity: this.#capacity(target),
      placement_request: request,
      ...(request.ttl_ms === null ? {} : { ttl_ms: request.ttl_ms }),
    });
  }

  #gate() {
    return { now: this.#now(), capabilityMaxAgeMs: this.#capabilityMaxAgeMs, allowWarmPool: this.#allowWarmPool };
  }

  resolve(input) {
    const request = normalizeRequest(input);
    const { targets, devices } = this.#snapshot();
    return request.mode === 'explicit'
      ? this.#resolveExplicit(request, devices)
      : this.#resolveRequirements(request, targets);
  }

  #resolveExplicit(request, devices) {
    const target = devices.get(request.device_id);
    if (!target) {
      throw new PlacementError(`device ${request.device_id} is not in the target inventory`, 'PLACEMENT_UNKNOWN_DEVICE', {
        reason: 'unknown_device',
      });
    }
    const { reason, effective_capabilities } = evaluateTarget(target, request, this.#gate());
    if (reason) {
      throw new PlacementError(`device ${request.device_id} is not placeable (${reason})`, 'PLACEMENT_DEVICE_INELIGIBLE', {
        reason,
      });
    }
    let lease;
    try {
      lease = this.#acquire(target, request);
    } catch (error) {
      if (error instanceof TargetLeaseError && error.code === 'LEASE_CONFLICT') {
        throw new PlacementError(`device ${request.device_id} is already leased`, 'PLACEMENT_LEASE_CONFLICT', {
          reason: 'at_capacity',
        });
      }
      throw error;
    }
    return decision(request, target, effective_capabilities, lease, summarize(1, new Map()));
  }

  #resolveRequirements(request, targets) {
    const gate = this.#gate();
    const rejected = new Map();
    const candidates = [];
    for (const target of targets.values()) {
      const { reason, effective_capabilities } = evaluateTarget(target, request, gate);
      if (reason) rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
      else candidates.push({ target, effective_capabilities });
    }
    for (const candidate of rankCandidates(candidates)) {
      let lease;
      try {
        lease = this.#acquire(candidate.target, request);
      } catch (error) {
        if (error instanceof TargetLeaseError && error.code === 'LEASE_CONFLICT') {
          rejected.set('at_capacity', (rejected.get('at_capacity') ?? 0) + 1);
          continue;
        }
        throw error;
      }
      return decision(
        request,
        candidate.target,
        candidate.effective_capabilities,
        lease,
        summarize(targets.size, rejected),
      );
    }
    throw new PlacementError('no eligible target satisfies the placement requirements', 'PLACEMENT_NO_CANDIDATE', {
      evaluation: summarize(targets.size, rejected),
    });
  }

  renew({ lease_id, holder_id, ttl_ms = null } = {}) {
    const id = requireId('lease_id', lease_id);
    requireId('holder_id', holder_id);
    const held = this.#leases.get(id);
    if (!held) throw new PlacementError('lease is expired or unknown', 'PLACEMENT_LEASE_EXPIRED', { reason: 'lease_expired' });
    const originalRequest = this.#leases.placementRequestFor(id);
    if (originalRequest === null) {
      throw new PlacementError('lease has no original placement request', 'PLACEMENT_LEASE_UNBOUND', {
        reason: 'unknown_placement',
      });
    }
    const request = normalizeRequest(originalRequest);
    const target = this.#snapshot().targets.get(held.target_id);
    if (!target) {
      throw new PlacementError(`target ${held.target_id} left the inventory`, 'PLACEMENT_TARGET_MISSING', {
        reason: 'unknown_target',
      });
    }
    const { reason } = evaluateTarget(target, request, this.#gate());
    if (reason) {
      throw new PlacementError(
        `target ${held.target_id} is not placeable (${reason})`,
        'PLACEMENT_TARGET_INELIGIBLE',
        { reason },
      );
    }
    return this.#leases.renew({ lease_id: id, holder_id, ...(ttl_ms === null ? {} : { ttl_ms }) });
  }

  release({ lease_id, holder_id = null } = {}) {
    return this.#leases.release({ lease_id, holder_id });
  }
}
