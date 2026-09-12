import path from 'node:path';
import { PolicyDeniedError } from './errors.js';
import {
  POLICY_CLASSES,
  capabilitiesFromAllowlist,
  parseCapability,
  pathCoveredBy,
  rejectTrustedOnlyForClass,
} from './capabilities.js';
import { RateLimiter } from './rate-limit.js';
import { SecretBroker, looksLikeSecretKey, stripUngrantedSecrets } from './secrets.js';
import { uxCommandBlocked } from './ux-blocked.js';

function asPrincipal(raw) {
  if (!raw || typeof raw !== 'object') return { id: 'anonymous', kind: 'mcp' };
  return { id: String(raw.id || 'anonymous'), kind: String(raw.kind || 'mcp') };
}

export class Policy {
  constructor(opts = {}) {
    const policyClass = opts.class ?? 'sandboxed';
    if (!POLICY_CLASSES.includes(policyClass)) {
      throw new PolicyDeniedError(`unknown policy class ${policyClass}`);
    }
    this.principal = asPrincipal(opts.principal);
    this.class = policyClass;
    this.allowedDirectories = Array.isArray(opts.allowedDirectories)
      ? [...opts.allowedDirectories]
      : [];
    this.blockedCommands = Array.isArray(opts.blockedCommands) ? [...opts.blockedCommands] : [];
    this.rateLimits = {
      execPerMinute: opts.rateLimits?.execPerMinute ?? Infinity,
      writePerMinute: opts.rateLimits?.writePerMinute ?? Infinity,
      screenPerMinute:
        opts.rateLimits?.screenPerMinute ?? opts.rateLimits?.capturePerMinute ?? Infinity,
    };
    this.budgets = {
      wallTimeMs: opts.budgets?.wallTimeMs ?? null,
      stepCount: opts.budgets?.stepCount ?? null,
      captureFiles: opts.budgets?.captureFiles ?? null,
      captureBytes: opts.budgets?.captureBytes ?? null,
    };
    this.broker = opts.broker instanceof SecretBroker ? opts.broker : (opts.broker ?? null);
    this.now = opts.now ?? (() => Date.now());
    this._limiter = new RateLimiter();
    this._steps = 0;
    this._startedAt = this.now();

    this.capabilities = [];
    this._parsed = [];
    for (const raw of opts.capabilities || []) {
      const parsed = parseCapability(raw);
      rejectTrustedOnlyForClass(parsed, this.class);
      this.capabilities.push(parsed.raw);
      this._parsed.push(parsed);
    }
  }

  static sandboxed(opts = {}) {
    const dirs = opts.allowedDirectories ?? [];
    return new Policy({
      ...opts,
      class: 'sandboxed',
      allowedDirectories: dirs,
      capabilities: [
        'process.exec:sandboxed',
        'network.egress:none',
        ...capabilitiesFromAllowlist(dirs),
        ...(opts.capabilities || []),
      ],
    });
  }

  static trusted(opts = {}) {
    const dirs = opts.allowedDirectories ?? [];
    return new Policy({
      ...opts,
      class: 'trusted',
      allowedDirectories: dirs,
      capabilities: [
        'process.exec:trusted',
        'network.egress:restricted',
        ...capabilitiesFromAllowlist(dirs),
        ...(opts.capabilities || []),
      ],
    });
  }

  /** Default MCP / ChatGPT path: sandboxed, no egress, no secrets. */
  static forMcp(opts = {}) {
    return Policy.sandboxed({
      principal: opts.principal ?? { id: 'mcp', kind: 'chatgpt' },
      allowedDirectories: opts.allowedDirectories ?? [],
      rateLimits: opts.rateLimits ?? { execPerMinute: 60, writePerMinute: 120 },
      budgets: opts.budgets ?? { wallTimeMs: 120_000, stepCount: 50 },
      blockedCommands: opts.blockedCommands ?? [],
      broker: opts.broker ?? null,
      now: opts.now,
    });
  }

  withAllowedDirectories(dirs) {
    const extras = this.capabilities.filter((raw) => {
      const parsed = parseCapability(raw);
      return (
        parsed.kind !== 'process.exec' &&
        parsed.kind !== 'network.egress' &&
        parsed.kind !== 'fs.read' &&
        parsed.kind !== 'fs.write'
      );
    });
    const cloneOpts = {
      principal: this.principal,
      allowedDirectories: dirs,
      capabilities: extras,
      rateLimits: this.rateLimits,
      budgets: this.budgets,
      blockedCommands: this.blockedCommands,
      broker: this.broker,
      now: this.now,
    };
    const next = this.class === 'trusted' ? Policy.trusted(cloneOpts) : Policy.sandboxed(cloneOpts);
    next._limiter = this._limiter;
    next._steps = this._steps;
    next._startedAt = this._startedAt;
    return next;
  }

  /**
   * Request-scoped lease: identical capabilities, class, rate limits, broker,
   * and clock as this policy, but a fresh step count and wall-time start. The
   * _limiter is shared so per-principal rate limits still apply across
   * concurrent requests; _steps and _startedAt are fresh so gateway uptime
   * does not starve new tasks (#56). Unlike withAllowedDirectories this must
   * NOT rebuild capability defaults: a policy without process.exec must stay
   * without it.
   */
  lease({ principal = this.principal } = {}) {
    const next = new Policy({
      class: this.class,
      principal,
      allowedDirectories: this.allowedDirectories,
      capabilities: this.capabilities,
      blockedCommands: this.blockedCommands,
      rateLimits: this.rateLimits,
      budgets: this.budgets,
      broker: this.broker,
      now: this.now,
    });
    next._limiter = this._limiter;
    return next;
  }

  has(kind, qualifier = null) {
    return this._parsed.some((c) => {
      if (c.kind !== kind) return false;
      if (qualifier == null) return true;
      if (c.qualifier === '*') return true;
      return c.qualifier === qualifier;
    });
  }

  worldOpen(action) {
    if (this.class !== 'trusted') return false;
    if (!this.allowedDirectories.includes('/')) return false;
    const kind = action === 'write' ? 'fs.write' : 'fs.read';
    return this._parsed.some((c) => c.kind === kind && c.qualifier === '/');
  }

  assertFs(action, targetPath) {
    const kind = action === 'write' ? 'fs.write' : 'fs.read';
    if (this.worldOpen(action)) {
      if (action === 'write') this.consume('write');
      return true;
    }
    const abs = path.resolve(targetPath);
    const covered = this._parsed.some((c) => {
      if (c.kind !== kind) return false;
      if (c.qualifier == null) {
        return this.allowedDirectories.some((dir) => dir !== '/' && pathCoveredBy(abs, dir));
      }
      if (c.qualifier === '/') return false;
      return pathCoveredBy(abs, c.qualifier);
    });
    if (!covered) {
      throw new PolicyDeniedError(
        `denied ${kind} on ${abs} for principal ${this.principal.id} (${this.class})`,
        { capability: kind, principal: this.principal.id, action }
      );
    }
    if (action === 'write') this.consume('write');
    return true;
  }

  assertExec() {
    const needed = this.class === 'trusted' ? 'trusted' : 'sandboxed';
    const ok = this._parsed.some((c) => {
      if (c.kind !== 'process.exec') return false;
      if (needed === 'sandboxed') return c.qualifier === 'sandboxed' || c.qualifier === 'trusted';
      return c.qualifier === 'trusted';
    });
    if (!ok) {
      throw new PolicyDeniedError(
        `denied process.exec:${needed} for principal ${this.principal.id}`,
        {
          capability: `process.exec:${needed}`,
          principal: this.principal.id,
          action: 'exec',
        }
      );
    }
    this.consume('exec');
    return true;
  }

  assertShell() {
    const ok = this._parsed.some((c) => c.kind === 'process.shell');
    if (!ok) {
      throw new PolicyDeniedError(`denied process.shell for principal ${this.principal.id}`, {
        capability: 'process.shell',
        principal: this.principal.id,
        action: 'shell',
      });
    }
    return true;
  }

  assertNetwork(mode = 'none') {
    if (mode === 'none') return true;
    if (this.class === 'sandboxed') {
      throw new PolicyDeniedError('sandboxed class has network.egress:none', {
        capability: 'network.egress:none',
        principal: this.principal.id,
        action: 'network',
      });
    }
    if (!this.has('network.egress', 'restricted') && !this.has('network.egress', '*')) {
      throw new PolicyDeniedError('denied network.egress:restricted', {
        capability: 'network.egress:restricted',
        principal: this.principal.id,
      });
    }
    return true;
  }

  assertSecret(name) {
    if (this.class !== 'trusted') {
      throw new PolicyDeniedError('sandboxed class cannot use secrets', {
        capability: `secrets.use:${name}`,
        principal: this.principal.id,
      });
    }
    const ok = this._parsed.some(
      (c) => c.kind === 'secrets.use' && (c.qualifier === '*' || c.qualifier === name)
    );
    if (!ok) {
      throw new PolicyDeniedError(`denied secrets.use:${name}`, {
        capability: `secrets.use:${name}`,
        principal: this.principal.id,
      });
    }
    return true;
  }

  assertScreenCapture(usage) {
    if (this.class !== 'trusted' || !this.has('screen.capture')) {
      throw new PolicyDeniedError('denied screen.capture', {
        capability: 'screen.capture',
        principal: this.principal.id,
        action: 'screen.capture',
      });
    }
    if (usage) {
      if (this.budgets.captureFiles != null && usage.files >= this.budgets.captureFiles) {
        throw new PolicyDeniedError(
          `capture file budget exceeded (${usage.files} >= ${this.budgets.captureFiles})`,
          { capability: 'screen.capture', principal: this.principal.id, action: 'screen.capture' }
        );
      }
      if (this.budgets.captureBytes != null && usage.bytes >= this.budgets.captureBytes) {
        throw new PolicyDeniedError(
          `capture byte budget exceeded (${usage.bytes} >= ${this.budgets.captureBytes})`,
          { capability: 'screen.capture', principal: this.principal.id, action: 'screen.capture' }
        );
      }
    }
    this.consume('screen');
    return true;
  }

  assertService(spec) {
    if (this.class !== 'trusted') {
      throw new PolicyDeniedError('sandboxed class cannot use system.service', {
        capability: `system.service:${spec}`,
        principal: this.principal.id,
      });
    }
    const ok = this._parsed.some((c) => {
      if (c.kind !== 'system.service') return false;
      if (c.qualifier === '*') return true;
      return (
        spec === c.qualifier || String(spec).startsWith(String(c.qualifier).replace(/\*$/, ''))
      );
    });
    if (!ok) {
      throw new PolicyDeniedError(`denied system.service:${spec}`, {
        capability: `system.service:${spec}`,
        principal: this.principal.id,
      });
    }
    return true;
  }

  consume(action) {
    if (action === 'exec') {
      if (
        !this._limiter.tryConsume(
          `${this.principal.id}:exec`,
          this.rateLimits.execPerMinute,
          60_000,
          this.now()
        )
      ) {
        throw new PolicyDeniedError('exec rate limit exceeded', {
          principal: this.principal.id,
          action: 'exec',
        });
      }
      this._steps += 1;
      if (this.budgets.stepCount != null && this._steps > this.budgets.stepCount) {
        throw new PolicyDeniedError(
          `step budget exceeded (${this._steps} > ${this.budgets.stepCount})`,
          {
            principal: this.principal.id,
            action: 'exec',
          }
        );
      }
    }
    if (action === 'write') {
      if (
        !this._limiter.tryConsume(
          `${this.principal.id}:write`,
          this.rateLimits.writePerMinute,
          60_000,
          this.now()
        )
      ) {
        throw new PolicyDeniedError('write rate limit exceeded', {
          principal: this.principal.id,
          action: 'write',
        });
      }
    }
    if (action === 'screen' || action === 'capture') {
      if (
        !this._limiter.tryConsume(
          `${this.principal.id}:screen`,
          this.rateLimits.screenPerMinute,
          60_000,
          this.now()
        )
      ) {
        throw new PolicyDeniedError('screen capture rate limit exceeded', {
          principal: this.principal.id,
          action: 'screen.capture',
        });
      }
    }
  }

  remainingWallTimeMs() {
    if (this.budgets.wallTimeMs == null) return null;
    return Math.max(0, this.budgets.wallTimeMs - (this.now() - this._startedAt));
  }

  _collectGrants(secretNames, sync) {
    const grants = {};
    if (!Array.isArray(secretNames) || secretNames.length === 0) return grants;
    if (!this.broker) {
      throw new PolicyDeniedError('secret broker hook is required to inject secrets');
    }
    for (const name of secretNames) {
      const g = sync ? this.broker.grantSync(name, this) : null;
      if (sync && g.expiresAt > this.now()) grants[g.envKey] = g.value;
    }
    return grants;
  }

  sealEnvSync(env, secretNames = []) {
    const grants = this._collectGrants(secretNames, true);
    return { ...stripUngrantedSecrets(env, Object.keys(grants)), ...grants };
  }

  async sealEnv(env, secretNames = []) {
    const grants = {};
    if (Array.isArray(secretNames) && secretNames.length > 0) {
      if (!this.broker || typeof this.broker.grant !== 'function') {
        throw new PolicyDeniedError('secret broker hook is required to inject secrets');
      }
      for (const name of secretNames) {
        const g = await this.broker.grant(name, this);
        if (g.expiresAt > this.now()) grants[g.envKey] = g.value;
      }
    }
    return { ...stripUngrantedSecrets(env, Object.keys(grants)), ...grants };
  }

  uxBlocked(command) {
    return uxCommandBlocked(command, this.blockedCommands);
  }
}

export { looksLikeSecretKey };
