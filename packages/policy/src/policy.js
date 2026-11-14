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
import { QuotaLedger } from './ledger.js';
import { SecretBroker, looksLikeSecretKey, stripUngrantedSecrets } from './secrets.js';
import { uxCommandBlocked } from './ux-blocked.js';
import { applyWorkloadPolicy, parseWorkload, resolveLeaseWorkload } from './workload.js';

function asPrincipal(raw) {
  if (!raw || typeof raw !== 'object') return { id: 'anonymous', kind: 'mcp' };
  return { id: String(raw.id || 'anonymous'), kind: String(raw.kind || 'mcp') };
}

function requestedRateLimits(opts) {
  return {
    execPerMinute: opts.rateLimits?.execPerMinute ?? Infinity,
    writePerMinute: opts.rateLimits?.writePerMinute ?? Infinity,
    screenPerMinute:
      opts.rateLimits?.screenPerMinute ?? opts.rateLimits?.capturePerMinute ?? Infinity,
  };
}

function requestedBudgets(opts) {
  return {
    wallTimeMs: opts.budgets?.wallTimeMs ?? null,
    stepCount: opts.budgets?.stepCount ?? null,
    captureFiles: opts.budgets?.captureFiles ?? null,
    captureBytes: opts.budgets?.captureBytes ?? null,
  };
}

function parsedCapabilityList(capabilities, policyClass) {
  const names = [];
  const parsed = [];
  for (const raw of capabilities) {
    const item = parseCapability(raw);
    rejectTrustedOnlyForClass(item, policyClass);
    names.push(item.raw);
    parsed.push(item);
  }
  return { names, parsed };
}

export class Policy {
  constructor(opts = {}) {
    const requestedClass = opts.class ?? 'sandboxed';
    if (!POLICY_CLASSES.includes(requestedClass)) {
      throw new PolicyDeniedError(`unknown policy class ${requestedClass}`);
    }
    this.principal = asPrincipal(opts.principal);
    this.workload = parseWorkload(opts.workload, { requireWorkload: opts.requireWorkload === true });
    const overlay = applyWorkloadPolicy(this.workload.kind, {
      class: requestedClass,
      capabilities: opts.capabilities || [],
      rateLimits: requestedRateLimits(opts),
      budgets: requestedBudgets(opts),
    });
    this.class = overlay.class;
    this.allowedDirectories = Array.isArray(opts.allowedDirectories)
      ? [...opts.allowedDirectories]
      : [];
    this.blockedCommands = Array.isArray(opts.blockedCommands) ? [...opts.blockedCommands] : [];
    this.rateLimits = overlay.rateLimits;
    this.budgets = overlay.budgets;
    this.broker = opts.broker instanceof SecretBroker ? opts.broker : (opts.broker ?? null);
    this.now = opts.now ?? (() => Date.now());
    this._limiter = new RateLimiter();
    this._ledger = opts.ledger instanceof QuotaLedger ? opts.ledger : new QuotaLedger();
    this._steps = 0;
    this._startedAt = this.now();
    const installed = parsedCapabilityList(overlay.capabilities, this.class);
    this.capabilities = installed.names;
    this._parsed = installed.parsed;
  }

  get quotaLedger() {
    return this._ledger;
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
      workload: opts.workload,
      requireWorkload: opts.requireWorkload,
      allowedDirectories: opts.allowedDirectories ?? [],
      rateLimits: opts.rateLimits ?? { execPerMinute: 60, writePerMinute: 120 },
      budgets: opts.budgets ?? { wallTimeMs: 120_000, stepCount: 50 },
      blockedCommands: opts.blockedCommands ?? [],
      broker: opts.broker ?? null,
      ledger: opts.ledger,
      now: opts.now,
    });
  }

  withAllowedDirectories(dirs) {
    // fs caps are rebuilt from `dirs`; every other grant (including
    // process.exec and network.egress) carries over verbatim — the class
    // factories must not silently re-add grants the parent lacks.
    const extras = this.capabilities.filter((raw) => {
      const parsed = parseCapability(raw);
      return parsed.kind !== 'fs.read' && parsed.kind !== 'fs.write';
    });
    const next = new Policy({
      principal: this.principal,
      workload: this.workload,
      class: this.class,
      allowedDirectories: dirs,
      capabilities: [...capabilitiesFromAllowlist(dirs), ...extras],
      rateLimits: this.rateLimits,
      budgets: this.budgets,
      blockedCommands: this.blockedCommands,
      broker: this.broker,
      ledger: this._ledger,
      now: this.now,
    });
    next._limiter = this._limiter;
    next._steps = this._steps;
    next._startedAt = this._startedAt;
    return next;
  }

  /**
   * Request-scoped lease: fresh step count and wall-time start. The limiter and
   * quota ledger are shared. Passing `workload` applies that kind's class cap
   * and quota envelope. Omitting `workload` inherits this policy's workload
   * (legacy callers stay interactive). `requireWorkload: true` without a kind
   * fail-safes to background. Background never upgrades to interactive.
   * Unlike withAllowedDirectories this must NOT rebuild capability defaults:
   * a policy without process.exec must stay without it, aside from background
   * demotion of trusted-only grants.
   */
  lease({ principal = this.principal, workload, requireWorkload = false } = {}) {
    const resolved = resolveLeaseWorkload(this.workload, { workload, requireWorkload });
    const next = new Policy({
      class: this.class,
      principal,
      workload: resolved,
      allowedDirectories: this.allowedDirectories,
      capabilities: this.capabilities,
      blockedCommands: this.blockedCommands,
      rateLimits: this.rateLimits,
      budgets: this.budgets,
      broker: this.broker,
      ledger: this._ledger,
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
        { capability: kind, principal: this.principal.id, action, workload: this.workload.kind }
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
          workload: this.workload.kind,
        }
      );
    }
    this.consume('exec');
    return true;
  }

  /**
   * `process.exec:sandboxed` authorizes execution only inside the effective OS
   * sandbox: fs.* grants bound filesystem access and the network.egress
   * qualifier binds egress. `backend` is the confinement the execution backend
   * installs before starting the program; 'os-sandbox' is the only enforcing
   * value today. A backend that cannot install those restrictions must deny
   * rather than run the program with ambient filesystem/network authority.
   * Trusted-class exec is ambient by explicit contract.
   */
  assertExecConfinement(backend = 'none') {
    if (this.class !== 'sandboxed' || backend === 'os-sandbox') return true;
    throw new PolicyDeniedError(
      `denied process.exec:sandboxed for principal ${this.principal.id}: execution backend cannot install the sandboxed filesystem/network restrictions`,
      {
        capability: 'process.exec:sandboxed',
        principal: this.principal.id,
        action: 'exec',
        workload: this.workload.kind,
      }
    );
  }

  assertShell() {
    const ok = this._parsed.some((c) => c.kind === 'process.shell');
    if (!ok) {
      throw new PolicyDeniedError(`denied process.shell for principal ${this.principal.id}`, {
        capability: 'process.shell',
        principal: this.principal.id,
        action: 'shell',
        workload: this.workload.kind,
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
        this._ledger.record(
          {
            principal: this.principal,
            workload: this.workload,
            action: 'screen',
            decision: 'deny',
            reason: 'capture_file_budget',
          },
          this.now()
        );
        throw new PolicyDeniedError(
          `capture file budget exceeded (${usage.files} >= ${this.budgets.captureFiles})`,
          {
            capability: 'screen.capture',
            principal: this.principal.id,
            action: 'screen.capture',
            workload: this.workload.kind,
          }
        );
      }
      if (this.budgets.captureBytes != null && usage.bytes >= this.budgets.captureBytes) {
        this._ledger.record(
          {
            principal: this.principal,
            workload: this.workload,
            action: 'screen',
            decision: 'deny',
            reason: 'capture_byte_budget',
          },
          this.now()
        );
        throw new PolicyDeniedError(
          `capture byte budget exceeded (${usage.bytes} >= ${this.budgets.captureBytes})`,
          {
            capability: 'screen.capture',
            principal: this.principal.id,
            action: 'screen.capture',
            workload: this.workload.kind,
          }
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
        spec === c.qualifier ||
        (c.qualifier?.endsWith('*') && spec.startsWith(c.qualifier.slice(0, -1)))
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
    const key = `${this.principal.id}:${this.workload.kind}:${action}`;
    const record = (decision, reason = null) => {
      this._ledger.record(
        {
          principal: this.principal,
          workload: this.workload,
          action,
          decision,
          reason,
        },
        this.now()
      );
    };
    if (action === 'exec') {
      if (!this._limiter.tryConsume(key, this.rateLimits.execPerMinute, 60_000, this.now())) {
        record('deny', 'rate_limit');
        throw new PolicyDeniedError('exec rate limit exceeded', {
          principal: this.principal.id,
          action: 'exec',
          workload: this.workload.kind,
        });
      }
      this._steps += 1;
      if (this.budgets.stepCount != null && this._steps > this.budgets.stepCount) {
        record('deny', 'step_budget');
        throw new PolicyDeniedError(
          `step budget exceeded (${this._steps} > ${this.budgets.stepCount})`,
          {
            principal: this.principal.id,
            action: 'exec',
            workload: this.workload.kind,
          }
        );
      }
      record('allow');
    }
    if (action === 'write') {
      if (!this._limiter.tryConsume(key, this.rateLimits.writePerMinute, 60_000, this.now())) {
        record('deny', 'rate_limit');
        throw new PolicyDeniedError('write rate limit exceeded', {
          principal: this.principal.id,
          action: 'write',
          workload: this.workload.kind,
        });
      }
      record('allow');
    }
    if (action === 'screen' || action === 'capture') {
      const screenKey = `${this.principal.id}:${this.workload.kind}:screen`;
      if (
        !this._limiter.tryConsume(screenKey, this.rateLimits.screenPerMinute, 60_000, this.now())
      ) {
        record('deny', 'rate_limit');
        throw new PolicyDeniedError('screen capture rate limit exceeded', {
          principal: this.principal.id,
          action: 'screen.capture',
          workload: this.workload.kind,
        });
      }
      record('allow');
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
