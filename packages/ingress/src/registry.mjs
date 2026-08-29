import fs from 'node:fs';
import path from 'node:path';
import { IngressConfigError, assertNever } from './errors.mjs';
import { createAdapterStatus } from './status.mjs';

const ADAPTER_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const KNOWN_TYPES = Object.freeze([
  'openai-secure-mcp-tunnel',
  'streamable-http',
  'stdio',
  'cloudflare',
]);

export { IngressConfigError, assertNever, createAdapterStatus, KNOWN_TYPES };

export function adapterIdOk(id) {
  return typeof id === 'string' && ADAPTER_ID_RE.test(id);
}

function asObject(raw, code, label) {
  if (!raw || Array.isArray(raw) || typeof raw !== 'object') {
    throw new IngressConfigError(`${label} must be an object`, code);
  }
  return raw;
}

/**
 * Generic ingress registry. Disabled adapters are skipped. Enabled adapters
 * with an unknown type fail closed. Type-specific validators are injected so
 * commanderd never needs a new import when a facade is added.
 */
export function loadIngressConfig(raw, { validators = {} } = {}) {
  if (raw == null || raw === '') {
    return { adapters: [], byId: new Map() };
  }
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new IngressConfigError(`ingress config is not JSON: ${err.message}`, 'INVALID_JSON');
    }
  }
  const root = asObject(parsed, 'INVALID_CONFIG', 'ingress config');
  const list = Array.isArray(root.adapters) ? root.adapters : root.adapter ? [root.adapter] : null;
  if (!list) {
    throw new IngressConfigError('ingress config requires adapters[]', 'INVALID_CONFIG');
  }
  if ('openai' in root || 'openai_tunnel' in root || 'openaiTunnel' in root) {
    throw new IngressConfigError(
      'do not use a global OpenAI switch; declare adapters[] with type',
      'GLOBAL_VENDOR_SWITCH',
    );
  }

  const adapters = [];
  const byId = new Map();
  for (const item of list) {
    const rec = asObject(item, 'INVALID_ADAPTER', 'adapter');
    if (!adapterIdOk(rec.id)) {
      throw new IngressConfigError(`invalid adapter id: ${rec.id}`, 'INVALID_ADAPTER_ID');
    }
    if (byId.has(rec.id)) {
      throw new IngressConfigError(`duplicate adapter id: ${rec.id}`, 'DUPLICATE_ADAPTER_ID');
    }
    const type = typeof rec.type === 'string' ? rec.type.trim() : '';
    if (!type) {
      throw new IngressConfigError(`adapter ${rec.id} is missing type`, 'MISSING_ADAPTER_TYPE');
    }
    const enabled = rec.enabled !== false;
    if (enabled && !KNOWN_TYPES.includes(type) && typeof validators[type] !== 'function') {
      throw new IngressConfigError(`unknown ingress adapter type: ${type}`, 'UNKNOWN_ADAPTER_TYPE');
    }
    const validator = validators[type];
    const specifics = enabled && typeof validator === 'function' ? validator(rec) : rec;
    const adapter = {
      id: rec.id,
      type,
      enabled,
      ...specifics,
      id: rec.id,
      type,
      enabled,
    };
    adapters.push(adapter);
    byId.set(adapter.id, adapter);
  }
  return { adapters, byId };
}

export function loadIngressConfigFile(file, options) {
  if (!file) return loadIngressConfig({ adapters: [] }, options);
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) {
    throw new IngressConfigError(`ingress config not found: ${resolved}`, 'CONFIG_MISSING');
  }
  return loadIngressConfig(fs.readFileSync(resolved, 'utf8'), options);
}

export function defaultIngressConfigPath(env = process.env) {
  if (env.COMMANDER_INGRESS_CONFIG) return path.resolve(env.COMMANDER_INGRESS_CONFIG);
  const xdg = env.XDG_CONFIG_HOME || path.join(env.HOME || '', '.config');
  return path.join(xdg, 'chefgroep-commander', 'ingress.json');
}
