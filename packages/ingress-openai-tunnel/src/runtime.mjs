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
import { buildProcessPlan, computeBackoff } from './process-plan.mjs';
import { redactAdapterError, redactAdapterText } from './redact.mjs';

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(), ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('aborted'), { code: 'ABORTED' }));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function probe(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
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
    this._child = null;
    this._stopping = false;
    this._reconnects = 0;
    this._startedAt = null;
    this._state = 'stopped';
    this._lastErrorClass = null;
    this._plan = null;
    this._adapter = null;
    this._secrets = null;
    this._verified = null;
    this._principal = null;
    this._useManaged = false;
    this._monitor = null;
  }

  get adapter() {
    return this._adapter;
  }

  async load(rawConfig, { lockPath, platform, arch } = {}) {
    const loaded = loadIngressConfig(rawConfig, {
      validators: { 'openai-secure-mcp-tunnel': validateOpenAiTunnelAdapter },
    });
    const adapter = [...loaded.byId.values()].find((item) => item.type === 'openai-secure-mcp-tunnel' && item.enabled);
    if (!adapter) {
      throw Object.assign(new Error('no enabled openai-secure-mcp-tunnel adapter'), { code: 'ADAPTER_DISABLED' });
    }
    const lock = loadTunnelClientLock(lockPath || adapter.lock_path);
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
    this._plan = buildProcessPlan({
      adapter,
      secrets,
      useManagedRuntime: this._useManaged,
      binaryPath: verified.path,
    });
    return this.snapshot();
  }

  snapshot() {
    const healthUrl = this._adapter
      ? `http://${this._adapter.health_listen_addr}/healthz`
      : null;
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
    };
  }

  persistStatus() {
    const file = this._adapter?.status_file;
    if (!file) return;
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(this.snapshot(), null, 2)}\n`, { mode: 0o600 });
  }

  async start() {
    if (!this._plan) throw Object.assign(new Error('runtime not loaded'), { code: 'NOT_LOADED' });
    this._stopping = false;
    this._state = 'starting';
    this.persistStatus();
    try {
      if (this._useManaged) {
        await this.#connectManaged();
      } else {
        await this.#spawnForeground();
        this.#watch();
      }
      await this.#waitReady();
      this._state = 'running';
      this._lastErrorClass = null;
      this._startedAt = this._startedAt || this.now();
      this.persistStatus();
      return this.snapshot();
    } catch (err) {
      this._state = 'failed';
      this._lastErrorClass = err.code || 'spawn';
      this.persistStatus();
      await this.#killChild();
      throw redactAdapterError(err, secretValuesFrom(this._secrets || {}));
    }
  }

  async stop() {
    this._stopping = true;
    if (this._monitor) {
      clearTimeout(this._monitor);
      this._monitor = null;
    }
    if (this._useManaged && this._adapter) {
      this.spawnSyncImpl(this._verified.path, ['runtimes', 'stop', this._adapter.alias], {
        encoding: 'utf8',
        timeout: 8000,
        env: this._plan.env,
      });
    }
    await this.#killChild();
    this._state = 'stopped';
    this._startedAt = null;
    this.persistStatus();
    return this.snapshot();
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  async health() {
    const ok = this._adapter ? await probe(`http://${this._adapter.health_listen_addr}/healthz`) : false;
    return { ...this.snapshot(), healthy: ok, state: ok ? this._state : this._state === 'stopped' ? 'stopped' : 'degraded' };
  }

  async ready() {
    const ok = this._adapter ? await probe(`http://${this._adapter.health_listen_addr}/readyz`) : false;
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
    const sink = () => {};
    child.stdout?.on('data', (chunk) => sink(redactAdapterText(chunk.toString(), secrets)));
    child.stderr?.on('data', (chunk) => sink(redactAdapterText(chunk.toString(), secrets)));
    child.once('error', (err) => {
      this._lastErrorClass = 'spawn';
      this._lastError = redactAdapterError(err, secrets);
    });
  }

  #watch() {
    const child = this._child;
    if (!child) return;
    child.once('exit', () => {
      this._child = null;
      if (this._stopping) return;
      this._state = 'reconnecting';
      this._lastErrorClass = 'reconnect';
      this._reconnects += 1;
      this.persistStatus();
      const delay = computeBackoff(this._reconnects - 1, this._adapter.backoff);
      this._monitor = setTimeout(() => {
        this._monitor = null;
        if (this._stopping) return;
        void this.start().catch(() => {});
      }, delay);
    });
  }

  async #waitReady(timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    let last = 'health';
    while (Date.now() < deadline) {
      const healthy = await probe(`http://${this._adapter.health_listen_addr}/healthz`);
      const ready = await probe(`http://${this._adapter.health_listen_addr}/readyz`);
      if (healthy && ready) return;
      last = healthy ? 'ready' : 'health';
      await sleep(50);
    }
    throw Object.assign(new Error('adapter not ready'), { code: last });
  }

  async #killChild() {
    const child = this._child;
    if (!child || child.killed) {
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
