import { redactSecrets as redactKnownValues } from '../../policy/src/index.js';

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bsk-proj-[A-Za-z0-9_-]{8,}\b/g,
  /\bsk-svcacct-[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._\-+=/]{8,}/gi,
  /\bCONTROL_PLANE_API_KEY\s*[:=]\s*\S+/g,
  /\bOPENAI_API_KEY\s*[:=]\s*\S+/g,
  /\bOPENAI_ADMIN_KEY\s*[:=]\s*\S+/g,
  /\bapi[_-]?key\s*[:=]\s*\S+/gi,
];

export function collectSecretValues(secrets = {}) {
  return Object.values(secrets).filter((value) => typeof value === 'string' && value.length >= 4);
}

export function redactAdapterText(text, secretValues = []) {
  let out = redactKnownValues(text, secretValues);
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

export function redactAdapterError(err, secretValues = []) {
  const message = redactAdapterText(err instanceof Error ? err.message : String(err), secretValues);
  const wrapped = new Error(message);
  wrapped.code = err?.code || 'ADAPTER_ERROR';
  wrapped.name = err?.name || 'Error';
  return wrapped;
}
