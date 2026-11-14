import { PolicyDeniedError } from './errors.js';

const NON_SECRET_ENV = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TERM',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'PATHEXT',
]);

const SECRET_KEY_RE =
  /(?:TOKEN|SECRET|PASSWORD|PASSPHRASE|API_KEY|AUTHORIZATION|CREDENTIALS?|(?:^|_)KEY$)/i;

export function looksLikeSecretKey(key) {
  if (!key) return false;
  if (NON_SECRET_ENV.has(key)) return false;
  return SECRET_KEY_RE.test(key);
}

/**
 * Hook: `resolve(name) => { value, envKey?, ttlMs } | null`
 * Injects only named secrets the policy grants, each with a TTL.
 */
export class SecretBroker {
  constructor({ resolve = null, now = () => Date.now() } = {}) {
    this.resolve = resolve;
    this.now = now;
    /** @type {Map<string, { value: string, envKey: string, expiresAt: number }>} */
    this.issued = new Map();
  }

  _materialize(name, policy, rec) {
    policy.assertSecret(name);
    if (!rec || rec.value == null) {
      throw new PolicyDeniedError(`secret ${name} is not available`, {
        capability: `secrets.use:${name}`,
      });
    }
    const ttlMs = Number.isFinite(rec.ttlMs) ? rec.ttlMs : 60_000;
    const grant = {
      value: String(rec.value),
      envKey: rec.envKey || name,
      expiresAt: this.now() + ttlMs,
    };
    this.issued.set(name, grant);
    return grant;
  }

  grantSync(name, policy) {
    if (typeof this.resolve !== 'function') {
      throw new PolicyDeniedError(`no secret broker hook for ${name}`, {
        capability: `secrets.use:${name}`,
      });
    }
    const rec = this.resolve(name, { principal: policy.principal, now: this.now() });
    if (rec && typeof rec.then === 'function') {
      throw new PolicyDeniedError('async secret broker hook requires Policy.sealEnv; spawnSync needs a sync resolve');
    }
    return this._materialize(name, policy, rec);
  }

  async grant(name, policy) {
    if (typeof this.resolve !== 'function') {
      throw new PolicyDeniedError(`no secret broker hook for ${name}`, {
        capability: `secrets.use:${name}`,
      });
    }
    const rec = await this.resolve(name, { principal: policy.principal, now: this.now() });
    return this._materialize(name, policy, rec);
  }

  activeEnv() {
    const now = this.now();
    const env = {};
    for (const grant of this.issued.values()) {
      if (grant.expiresAt > now) env[grant.envKey] = grant.value;
    }
    return env;
  }

  activeValues() {
    return Object.values(this.activeEnv());
  }
}

export function stripUngrantedSecrets(env, grantedEnvKeys = []) {
  const allowed = new Set(grantedEnvKeys);
  const out = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (looksLikeSecretKey(key) && !allowed.has(key)) continue;
    out[key] = value;
  }
  return out;
}

export function redactSecrets(text, secretValues = []) {
  if (text == null) return '';
  let out = String(text);
  for (const value of secretValues) {
    if (!value) continue;
    const token = String(value);
    if (token.length < 4) continue;
    out = out.split(token).join('[REDACTED]');
  }
  out = out.replace(/CHEF_FAKE_SERVICE_TOKEN\s*[:=]\s*\S+/gi, 'CHEF_FAKE_SERVICE_TOKEN=[REDACTED]');
  return out;
}
