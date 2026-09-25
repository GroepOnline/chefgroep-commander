/**
 * Redact secrets and noisy credential-shaped strings before anything is
 * written to FTS5. FTS indexes redacted metadata/summaries only — never
 * raw stdout, env values, or secrets.
 */

const PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._\-+=\/]+/gi, 'Bearer [REDACTED]'],
  [/ghp_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB]'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED_GITHUB]'],
  [/sk-[A-Za-z0-9]{10,}/g, '[REDACTED_KEY]'],
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]'],
  [/AKIA[0-9A-Z]{16}/g, '[REDACTED_AWS]'],
  [/(?:password|token|secret|api[_-]?key)\s*[:=]\s*\S+/gi, '[REDACTED_ASSIGNMENT]'],
];

const FORBIDDEN_EVENT_KEYS = new Set([
  'stdout',
  'stderr',
  'env',
  'env_overlay',
  'environment',
  'secret',
  'secrets',
  'token',
  'password',
]);

export function redact(text) {
  if (text == null) return '';
  let out = String(text);
  for (const [re, replacement] of PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

export function assertNoForbiddenKeys(obj, path = '') {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => assertNoForbiddenKeys(item, `${path}[${i}]`));
    return;
  }
  for (const [key, value] of Object.entries(obj)) {
    const here = path ? `${path}.${key}` : key;
    if (FORBIDDEN_EVENT_KEYS.has(key)) {
      throw new Error(`audit event must not include ${here}`);
    }
    assertNoForbiddenKeys(value, here);
  }
}

export { FORBIDDEN_EVENT_KEYS };
