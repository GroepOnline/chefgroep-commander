import fs from 'node:fs';
import path from 'node:path';
import { IngressConfigError } from '../../ingress/src/errors.mjs';
import { looksLikeSecretKey } from '../../policy/src/index.js';

const TUNNEL_ID_RE = /^tunnel_[0-9a-f]{32}$/;

export class AdapterSecretError extends IngressConfigError {
  constructor(message, code = 'SECRET_ERROR') {
    super(message, code);
    this.name = 'AdapterSecretError';
  }
}

function readSecretFile(file, label) {
  if (!file) throw new AdapterSecretError(`${label} file is required`, 'SECRET_MISSING');
  const resolved = path.resolve(file);
  let raw;
  try {
    raw = fs.readFileSync(resolved, 'utf8');
  } catch {
    throw new AdapterSecretError(`${label} file is unreadable`, 'SECRET_UNREADABLE');
  }
  const value = String(raw).trim();
  if (!value) throw new AdapterSecretError(`${label} file is empty`, 'SECRET_EMPTY');
  return { file: resolved, value };
}

export function loadAdapterSecrets(spec = {}) {
  const tunnel = readSecretFile(spec.tunnel_id_file, 'tunnel id');
  if (!TUNNEL_ID_RE.test(tunnel.value)) {
    throw new AdapterSecretError('tunnel id format is invalid', 'SECRET_INVALID');
  }
  const apiKey = readSecretFile(spec.api_key_file, 'api key');
  if (apiKey.value.length < 16) {
    throw new AdapterSecretError('api key is too short', 'SECRET_INVALID');
  }
  if (/\s/.test(apiKey.value)) {
    throw new AdapterSecretError('api key must not contain whitespace', 'SECRET_INVALID');
  }
  let gatewayBearer = null;
  if (spec.gateway_bearer_file) {
    gatewayBearer = readSecretFile(spec.gateway_bearer_file, 'gateway bearer');
  }
  return {
    tunnel_id: tunnel.value,
    tunnel_id_file: tunnel.file,
    api_key: apiKey.value,
    api_key_file: apiKey.file,
    gateway_bearer: gatewayBearer?.value || null,
    gateway_bearer_file: gatewayBearer?.file || null,
  };
}

export function secretValuesFrom(secrets) {
  return [secrets.tunnel_id, secrets.api_key, secrets.gateway_bearer].filter(Boolean);
}

export function assertNoAdminKey(env = {}) {
  for (const key of Object.keys(env)) {
    if (key === 'OPENAI_ADMIN_KEY' || key === 'OPENAI_ADMIN_API_KEY') {
      throw new AdapterSecretError('admin key must not be present in adapter env', 'ADMIN_KEY_FORBIDDEN');
    }
  }
}

export function looksLikeAdapterSecretKey(key) {
  return looksLikeSecretKey(key) || /OPENAI|CONTROL_PLANE|TUNNEL_ID|API_KEY/i.test(key);
}
