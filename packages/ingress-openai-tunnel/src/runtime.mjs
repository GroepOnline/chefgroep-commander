import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createAdapterStatus } from '../../ingress/src/status.mjs';
import { loadIngressConfig } from '../../ingress/src/registry.mjs';
import { loadTunnelClientLock } from './lock.mjs';
import { binarySupportsRuntimes, verifyPinnedBinary } from './binary.mjs';
import { validateOpenAiTunnelAdapter } from './config.mjs';
import { loadAdapterSecrets, secretValuesFrom } from './secrets.mjs';
import { translateIngressPrincipal } from './principal.mjs';
import { buildProcessEnv, buildProcessPlan, computeBackoff } from './process-plan.mjs';
import { redactAdapterError, redactAdapterText } from './redact.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probe(url, fetchImpl = fetch, timeoutMs = 1500) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

export class OpenAiTunnelRuntime {
  constructor(options = {}) {
    this.spawnImpl = options.spawnImpl || spawn;
    this.spawnSyncImpl = options.spawnSyncImpl || spawnSync;
    this.fetchImpl = options.fetchImpl || fetch;
    this.now = options.now || (() => new Date().toISOString());
    this.env = options.env || process.env;
    this._child = null;
    this._stopping = false;
    this._epoch = 0;
    this._reconnects = 0;
    this._startedAt = null;
    this._state = 'stopped';
    this._lastErrorClass = null;
    this._lastCleanupError = null;
    this._plan = null;
    this._adapter = null;
    this._secrets = null;
    this._verified = null;
    this._principal = null;
    this._useManaged = false;
    this._monitor = null;
    this._readyTimeoutMs = options.readyTimeoutMs || 60_000;
  }

  get adapter() {
    return this._adapter;
  }

  async load(rawConfig, { lockPath, platform, arch, buildPlan = true } = {}) {
    const loaded = loadIngressConfig(rawConfig, {
      validators: { 'openai-secure-mcp-tunnel': validateOpenAiTunnelAdapter },
    });
    const adapter = [...loaded.byId.values()].find((item) => item.type === 'openai-secure-mcp-tunnel' && item.enabled);
    if (!adapter) {
      throw Object.assign(new Error('no enabled openai-secure-mcp-tunnel adapter'), { code: 'ADAPTER_DISABLED' });
    }
    const lock = loadTunnelClientLock(lockPath || adapter.lock_path || undefined);
    const verified = verifyPinnedBinary({
      binaryPath: adapter.binary_path,
      lock,
      binarySha256: adapter.binary_sha256,
      platform,
      arch,
      flavor: adapter.flavor,
      spawnImpl: this.spawnSyncImpl,
    });
    const secrets = loadAdapterSecrets(adapter.secrets);
    const supportsRuntimes = binarySupportsRuntimes(verified.path, this.spawnSyncImpl);
    const useManaged =
      adapter.supervision === 'managed-runtime' || (adapter.supervision === 'auto' && supportsRuntimes);
    if (adapter.supervision === 'managed-runtime' && !supportsRuntimes) {
      throw Object.assign(new Error('managed runtime requested but binary has no runtimes command'), {
        code: 'RUNTIME_UNSUPPORTED',
      });
    }
    this._adapter = adapter;
    this._secrets = secrets;
    this._verified = verified;
    this._useManaged = Boolean(useManaged);
    this._principal = translateIngressPrincipal(adapter);
    this._plan = buildPlan
      ? buildProcessPlan({
          adapter,
          secrets,
          useManagedRuntime: this._useManaged,
          binaryPath: verified.path,
        })
      : null;
    return this.snapshot();
  }

  snapshot() {
    const healthUrl = this._adapter ? `http://${this._adapter.health_listen_addr}/healthz` : null;
    const readyUrl = this._adapter ? `http://${this._adapter.health_listen_addr}/readyz` : null;
    return {
      ...createAdapterStatus({
        adapter_id: this._adapter?.id,
        type: this._adapter?.type || 'openai-secure-mcp-tunnel',
        state: this._state,
        healthy: this._state === 'running',
        ready: this._state === 'running',
        connections: this._state === 'running' ? 1 : 0,
        reconnect_count: this._reconnects,
        last_error_class: this._lastErrorClass,
        started_at: this._startedAt,
        version: this._verified?.version || null,
      }),
      principal: this._principal,
      health_url: healthUrl,
      ready_url: readyUrl,
      mcp_url: this._adapter?.mcp_url || null,
      pid: this._child?.pid || null,
      use_managed_runtime: this._useManaged,
      ...(this._lastCleanupError ? { cleanup_error: this._lastCleanupError } : {}),
    };
  }

  statusFilePath() {
    if (this._adapter?.status_file) return this._adapter.status_file;
    const env = this.env;
    if (env.COMMANDER_INGRESS_STATUS_FILE) return env.COMMANDER_INGRESS_STATUS_FILE;
    const stateHome = env.XDG_STATE_HOME || path.join(env.HOME || '', '.local/state');
    return path.join(stateHome, 'chefgroep-commander', 'ingress-status.json');
  }

  persistStatus() {
    const file = this.statusFilePath();
    if (!file) return;
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(this.snapshot(), null, 2)}\n`, { mode: 0o600 });
  }

  async start() {
    if (!this._adapter) {
      throw Object.assign(new Error('runtime not loaded'), { code: 'NOT_LOADED' });
    }
    if (!this._plan) {
      throw Object.assign(
        new Error('runtime loaded without process plan (read-only); reload with buildPlan: true before start()'),
        { code: 'PLAN_NOT_BUILT' },
      );
    }
    const epoch = ++this._epoch;
    this._stopping = false;
    this._lastCleanupError = null;
    this._state = 'starting';
    this.persistStatus();
    try {
      this._plan.ensureAuthHeaderFile?.();
      if (this._useManaged) {
        await this.#connectManaged();
      } else {
        await this.#spawnForeground();
        this.#watch(epoch);
      }
      await this.#waitReady(epoch);
      if (this._epoch !== epoch || this._stopping) return this.snapshot();
      this._state = 'running';
      this._startedAt = this._startedAt || this.now();
      this.persistStatus();
      return this.snapshot();
    } catch (err) {
      if (this._epoch !== epoch || this._stopping) return this.snapshot();
      await this.#killChild();
      if (this._useManaged) {
        // A failed readiness wait must not leave the managed runtime running:
        // 'runtimes connect' is not tracked as this child, so #killChild no-ops.
        if (this._adapter && this._plan) {
          try {
            this.spawnSyncImpl(this._verified.path, ['runtimes', 'stop', this._adapter.alias], {
              encoding: 'utf8', timeout: 8000, env: this._plan.env,
            });
          } catch { /* best-effort cleanup of the managed runtime */ }
        }
        const secrets = secretValuesFrom(this._secrets || {});
        let cleanupError = null;
        try {
          this._plan?.cleanupAuthHeaderFile?.();
          this._lastCleanupError = null;
        } catch (errCleanup) {
          cleanupError = redactAdapterError(errCleanup, secrets);
          this._lastCleanupError = cleanupError.message;
        }
        this._state = 'failed';
        this._lastErrorClass = err.code || 'spawn';
        this.persistStatus();
        const redactedErr = redactAdapterError(err, secrets);
        if (cleanupError) {
          redactedErr.cleanup_error = cleanupError.message;
          process.stderr.write(`commander.ingress.auth_cleanup_failed: ${cleanupError.message}\n`);
        }
        throw redactedErr;
      }
      // Foreground supervision: a slow or failed start must not permanently
      // give up. Schedule a backoff retry so the supervisor keeps trying.
      this._lastErrorClass = err.code || 'spawn';
      this.#scheduleReconnect(epoch);
      return this.snapshot();
    }
  }

  async stop() {
    this._stopping = true;
    this._epoch += 1;
    if (this._monitor) {
      clearTimeout(this._monitor);
      this._monitor = null;
    }
    if (this._useManaged && this._adapter && this._verified) {
      let stopEnv = this._plan?.env;
      if (!stopEnv) {
        try {
          stopEnv = this._secrets
            ? buildProcessEnv({
                adapter: this._adapter,
                secrets: this._secrets,
                useManagedRuntime: this._useManaged,
              })
            : this.env;
        } catch {
          stopEnv = this.env;
        }
      }
      this.spawnSyncImpl(this._verified.path, ['runtimes', 'stop', this._adapter.alias], {
        encoding: 'utf8',
        timeout: 8000,
        env: stopEnv,
      });
    }
    await this.#killChild();
    let cleanupError = null;
    try {
      this._plan?.cleanupAuthHeaderFile?.();
      this._lastCleanupError = null;
    } catch (errCleanup) {
      const secrets = secretValuesFrom(this._secrets || {});
      cleanupError = redactAdapterError(errCleanup, secrets);
      this._lastCleanupError = cleanupError.message;
    }
    this._state = 'stopped';
    this._startedAt = null;
    this.persistStatus();
    if (cleanupError) {
      process.stderr.write(`commander.ingress.auth_cleanup_failed: ${cleanupError.message}\n`);
    }
    return this.snapshot();
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  async health() {
    const ok = this._adapter ? await probe(`http://${this._adapter.health_listen_addr}/healthz`, this.fetchImpl) : false;
    return { ...this.snapshot(), healthy: ok, state: ok ? this._state : this._state === 'stopped' ? 'stopped' : 'degraded' };
  }

  async ready() {
    const ok = this._adapter ? await probe(`http://${this._adapter.health_listen_addr}/readyz`, this.fetchImpl) : false;
    return { ...this.snapshot(), ready: ok };
  }

  async #connectManaged() {
    const result = this.spawnSyncImpl(this._plan.argv[0], this._plan.argv.slice(1), {
      encoding: 'utf8',
      timeout: 15_000,
      env: this._plan.env,
    });
    if (result.status !== 0) {
      const text = redactAdapterText(`${result.stdout || ''}${result.stderr || ''}`, secretValuesFrom(this._secrets));
      throw Object.assign(new Error(text || 'runtimes connect failed'), { code: 'spawn' });
    }
  }

  async #spawnForeground() {
    await this.#killChild();
    const child = this.spawnImpl(this._plan.argv[0], this._plan.argv.slice(1), {
      env: this._plan.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this._child = child;
    const secrets = secretValuesFrom(this._secrets);
    child.stdout?.on('data', (chunk) => redactAdapterText(chunk.toString(), secrets));
    child.stderr?.on('data', (chunk) => redactAdapterText(chunk.toString(), secrets));
    child.once('error', (err) => {
      this._lastErrorClass = 'spawn';
      this._lastError = redactAdapterError(err, secrets);
    });
  }

  #watch(epoch) {
    const child = this._child;
    if (!child) return;
    child.once('exit', () => {
      if (this._child === child) this._child = null;
      if (this._epoch !== epoch || this._stopping) return;
      this._lastErrorClass = 'reconnect';
      this.#scheduleReconnect(epoch);
    });
  }

  #scheduleReconnect(epoch) {
    if (this._epoch !== epoch || this._stopping) return;
    if (this._monitor) return;
    this._state = 'reconnecting';
    this._reconnects += 1;
    this.persistStatus();
    const delay = computeBackoff(this._reconnects - 1, this._adapter.backoff);
    this._monitor = setTimeout(() => {
      this._monitor = null;
      if (this._epoch !== epoch || this._stopping) return;
      void this.start().catch(() => {});
    }, delay);
  }

  async #waitReady(epoch, timeoutMs = this._readyTimeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let last = 'health';
    while (Date.now() < deadline) {
      if (this._epoch !== epoch || this._stopping) {
        throw Object.assign(new Error('adapter start aborted'), { code: 'ABORTED' });
      }
      const healthBudget = Math.min(1500, deadline - Date.now());
      const healthy = await probe(
        `http://${this._adapter.health_listen_addr}/healthz`,
        this.fetchImpl,
        healthBudget,
      );
      const readyBudget = deadline - Date.now();
      if (readyBudget <= 0) break;
      const ready = await probe(
        `http://${this._adapter.health_listen_addr}/readyz`,
        this.fetchImpl,
        Math.min(1500, readyBudget),
      );
      if (healthy && ready) return;
      last = healthy ? 'ready' : 'health';
      const remaining = deadline - Date.now();
      if (remaining > 0) await sleep(Math.min(50, remaining));
    }
    throw Object.assign(new Error('adapter not ready'), { code: last });
  }

  async #killChild() {
    const child = this._child;
    if (!child || child.exitCode != null || child.signalCode) {
      this._child = null;
      return;
    }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 1500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
    this._child = null;
  }
}

export { computeBackoff, buildProcessPlan };
