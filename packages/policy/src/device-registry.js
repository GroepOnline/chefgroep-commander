import { PolicyDeniedError } from './errors.js';

export const DEVICE_LIFECYCLES = Object.freeze([
  'active',
  'maintenance',
  'offline-expected',
  'retired',
  'revoked',
]);
export const DEVICE_HEALTH = Object.freeze([
  'healthy',
  'degraded',
  'unhealthy',
  'offline',
  'unknown',
]);
export const ADAPTER_CREDENTIAL_STATES = Object.freeze([
  'valid',
  'missing',
  'expired',
  'revoked',
  'unknown',
]);

function normalizeAdapter(name, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PolicyDeniedError(`invalid adapter state ${name}`);
  }
  const health = input.health ?? 'unknown';
  const credential_state = input.credential_state ?? 'unknown';
  if (!DEVICE_HEALTH.includes(health)) {
    throw new PolicyDeniedError(`invalid adapter health ${health}`);
  }
  if (!ADAPTER_CREDENTIAL_STATES.includes(credential_state)) {
    throw new PolicyDeniedError(`invalid adapter credential state ${credential_state}`);
  }
  return Object.freeze({ health, credential_state });
}

function normalizeStringArray(name, value) {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value)) {
    throw new PolicyDeniedError(`device ${name} must be an array`);
  }
  if (value.some((item) => typeof item !== 'string' || item.length === 0)) {
    throw new PolicyDeniedError(`device ${name} must contain non-empty strings`);
  }
  return Object.freeze([...value]);
}

function normalizeDevice(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PolicyDeniedError('device record is required');
  }
  if (typeof input.device_id !== 'string' || input.device_id.trim().length === 0) {
    throw new PolicyDeniedError('device_id must be a non-empty string');
  }
  const device_id = input.device_id.trim();
  const lifecycle = input.lifecycle ?? 'active';
  const health = input.health ?? 'unknown';
  if (!DEVICE_LIFECYCLES.includes(lifecycle)) {
    throw new PolicyDeniedError(`invalid device lifecycle ${lifecycle}`);
  }
  if (!DEVICE_HEALTH.includes(health)) {
    throw new PolicyDeniedError(`invalid device health ${health}`);
  }
  if (
    input.adapters !== undefined &&
    (!input.adapters || typeof input.adapters !== 'object' || Array.isArray(input.adapters))
  ) {
    throw new PolicyDeniedError('device adapters must be an object');
  }
  if (
    input.priority !== undefined &&
    (typeof input.priority !== 'number' || !Number.isFinite(input.priority))
  ) {
    throw new PolicyDeniedError('device priority must be a finite number');
  }
  const adapters = Object.create(null);
  for (const [name, state] of Object.entries(input.adapters || {})) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(name)) {
      throw new PolicyDeniedError(`invalid adapter name ${name}`);
    }
    adapters[name] = normalizeAdapter(name, state);
  }
  return Object.freeze({
    device_id,
    lifecycle,
    health,
    roles: normalizeStringArray('roles', input.roles),
    capabilities: normalizeStringArray('capabilities', input.capabilities),
    allowed_roots: normalizeStringArray('allowed_roots', input.allowed_roots),
    adapters: Object.freeze(adapters),
    priority: input.priority ?? 100,
  });
}

function hasCapability(device, required) {
  if (device.capabilities.includes(required)) return true;
  if (!required.includes(':')) {
    return device.capabilities.some((value) => value.startsWith(`${required}:`));
  }
  if (required.startsWith('system.service:')) {
    const requiredSpec = required.slice('system.service:'.length);
    return device.capabilities.some((value) => {
      if (!value.startsWith('system.service:')) return false;
      const grantedSpec = value.slice('system.service:'.length);
      if (grantedSpec === '*') return true;
      return grantedSpec.endsWith('*') && requiredSpec.startsWith(grantedSpec.slice(0, -1));
    });
  }
  return false;
}

export class DeviceRegistry {
  constructor({ devices = [] } = {}) {
    this.devices = new Map();
    for (const input of devices) {
      const device = normalizeDevice(input);
      if (this.devices.has(device.device_id)) {
        throw new PolicyDeniedError(`duplicate device_id ${device.device_id}`);
      }
      this.devices.set(device.device_id, device);
    }
  }

  get(deviceId) {
    return this.devices.get(deviceId) || null;
  }
  list() {
    return [...this.devices.values()];
  }

  check(deviceId, { adapter = null, requiredCapabilities = [], requireOnline = true } = {}) {
    if (!Array.isArray(requiredCapabilities)) {
      throw new PolicyDeniedError('requiredCapabilities must be an array');
    }
    const device = this.get(deviceId);
    if (!device) return { eligible: false, reason: 'unknown_device', device: null };
    if (device.lifecycle !== 'active') {
      return { eligible: false, reason: `lifecycle_${device.lifecycle}`, device };
    }
    if (requireOnline && !['healthy', 'degraded'].includes(device.health)) {
      return { eligible: false, reason: `host_${device.health}`, device };
    }
    if (adapter) {
      const state = device.adapters[adapter];
      if (!state) return { eligible: false, reason: 'adapter_missing', device };
      if (!['healthy', 'degraded'].includes(state.health)) {
        return { eligible: false, reason: `adapter_${state.health}`, device };
      }
      if (state.credential_state !== 'valid') {
        return { eligible: false, reason: `credential_${state.credential_state}`, device };
      }
    }
    const required = [...requiredCapabilities].map(String);
    const missing = required.find((capability) => !hasCapability(device, capability));
    if (missing) return { eligible: false, reason: `missing_capability:${missing}`, device };
    return { eligible: true, reason: 'eligible', device };
  }

  assertEligible(deviceId, options = {}) {
    const result = this.check(deviceId, options);
    if (!result.eligible) {
      throw new PolicyDeniedError(`device ${deviceId} is not eligible (${result.reason})`, {
        capability: (options.requiredCapabilities || []).join(','),
        action: 'device.route',
      });
    }
    return result.device;
  }

  select({ role = null, adapter = null, requiredCapabilities = [], requireOnline = true } = {}) {
    const eligible = this.list().filter((device) => {
      if (role && !device.roles.includes(role)) return false;
      return this.check(device.device_id, { adapter, requiredCapabilities, requireOnline })
        .eligible;
    });
    eligible.sort((a, b) => a.priority - b.priority || a.device_id.localeCompare(b.device_id));
    if (!eligible.length) {
      throw new PolicyDeniedError('no eligible device matches requested role/capabilities', {
        capability: [...requiredCapabilities].join(','),
        action: 'device.select',
      });
    }
    return eligible[0];
  }
}

export function parseDeviceInventory(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    throw new PolicyDeniedError('device inventory must be valid JSON');
  }
  const devices = Array.isArray(parsed) ? parsed : parsed?.devices;
  if (!Array.isArray(devices)) {
    throw new PolicyDeniedError('device inventory must be an array or {devices:[...]}');
  }
  return new DeviceRegistry({ devices });
}
