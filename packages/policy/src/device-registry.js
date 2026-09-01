import { PolicyDeniedError } from './errors.js';

export const DEVICE_LIFECYCLES = Object.freeze([
  'active', 'maintenance', 'offline-expected', 'retired', 'revoked',
]);
export const DEVICE_HEALTH = Object.freeze([
  'healthy', 'degraded', 'unhealthy', 'offline', 'unknown',
]);
export const ADAPTER_CREDENTIAL_STATES = Object.freeze([
  'valid', 'missing', 'expired', 'revoked', 'unknown',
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

function normalizeDevice(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PolicyDeniedError('device record is required');
  }
  const device_id = String(input.device_id || '').trim();
  if (!device_id) throw new PolicyDeniedError('device_id is required');
  const lifecycle = input.lifecycle ?? 'active';
  const health = input.health ?? 'unknown';
  if (!DEVICE_LIFECYCLES.includes(lifecycle)) {
    throw new PolicyDeniedError(`invalid device lifecycle ${lifecycle}`);
  }
  if (!DEVICE_HEALTH.includes(health)) {
    throw new PolicyDeniedError(`invalid device health ${health}`);
  }
  const adapters = {};
  for (const [name, state] of Object.entries(input.adapters || {})) {
    adapters[String(name)] = normalizeAdapter(name, state);
  }
  return Object.freeze({
    device_id,
    lifecycle,
    health,
    roles: Object.freeze([...(input.roles || [])].map(String)),
    capabilities: Object.freeze([...(input.capabilities || [])].map(String)),
    allowed_roots: Object.freeze([...(input.allowed_roots || [])].map(String)),
    adapters: Object.freeze(adapters),
    priority: Number.isFinite(input.priority) ? Number(input.priority) : 100,
  });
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

  get(deviceId) { return this.devices.get(deviceId) || null; }
  list() { return [...this.devices.values()]; }

  check(deviceId, { adapter = null, requiredCapabilities = [], requireOnline = true } = {}) {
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
    const missing = required.find((capability) => !device.capabilities.includes(capability));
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
      return this.check(device.device_id, { adapter, requiredCapabilities, requireOnline }).eligible;
    });
    eligible.sort((a, b) => a.priority - b.priority || a.device_id.localeCompare(b.device_id));
    if (!eligible.length) {
      throw new PolicyDeniedError('no eligible device matches requested role/capabilities', {
        capability: [...requiredCapabilities].join(','), action: 'device.select',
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
