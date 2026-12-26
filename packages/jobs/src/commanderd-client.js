import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { buildChildEnv } from './env.js';

export class CommanderdClient {
  constructor({ commanderdPath, statePath, deviceId, requestTimeoutMs = 30_000, shutdownTimeoutMs = 5_000 } = {}) {
    if (!commanderdPath) throw new Error('commanderdPath is required');
    if (!statePath) throw new Error('statePath is required');
    if (!deviceId) throw new Error('deviceId is required');
    if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) {
      throw new Error('requestTimeoutMs must be a positive number');
    }
    if (!Number.isFinite(shutdownTimeoutMs) || shutdownTimeoutMs <= 0) {
      throw new Error('shutdownTimeoutMs must be a positive number');
    }
    this.commanderdPath = commanderdPath;
    this.statePath = statePath;
    this.deviceId = deviceId;
    this.requestTimeoutMs = requestTimeoutMs;
    this.shutdownTimeoutMs = shutdownTimeoutMs;
    this.child = null;
    this.ready = null;
    this.readyInfo = null;
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';
    this.closing = false;
    this.closed = false;
  }

  async start() {
    if (this.closed) throw new Error('commanderd supervisor is closed');
    if (this.child && this.child.exitCode == null && this.ready) return this.ready;
    this.closing = false;
    const child = spawn(this.commanderdPath, [
      'supervise-json', '--state', this.statePath, '--device', this.deviceId,
    ], {
      env: buildChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.stderr = '';
    this.ready = new Promise((resolve, reject) => {
      // A child that stays alive but never announces readiness must not wedge
      // every request (and close) forever.
      const timer = setTimeout(() => {
        this._resolveReady = null;
        this._rejectReady = null;
        reject(new Error(`commanderd supervisor did not become ready within ${this.requestTimeoutMs}ms`));
        child.kill('SIGKILL');
      }, this.requestTimeoutMs);
      timer.unref?.();
      this._resolveReady = (value) => {
        clearTimeout(timer);
        resolve(value);
      };
      this._rejectReady = (error) => {
        clearTimeout(timer);
        reject(error);
      };
    });
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', (line) => this._onLine(line));
    child.stderr.on('data', (buf) => {
      this.stderr = `${this.stderr}${buf.toString()}`.slice(-8192);
    });
    child.on('error', (error) => this._onClose(error));
    // EPIPE on stdin is expected when the supervisor dies mid-write. The write
    // callback and _onClose already reject pending requests; without a listener
    // the stream 'error' event would be an uncaught exception in the gateway.
    child.stdin.on('error', () => {});
    child.on('close', (code, signal) => {
      const error = this.closing
        ? null
        : new Error(`commanderd supervisor exited (${code ?? signal ?? 'unknown'}): ${this.stderr.trim()}`);
      this._onClose(error);
    });
    return this.ready;
  }

  _onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.event === 'ready') {
      this.readyInfo = message;
      this._resolveReady?.(message);
      this._resolveReady = null;
      this._rejectReady = null;
      return;
    }
    const key = String(message.id);
    const pending = this.pending.get(key);
    if (!pending) return;
    this.pending.delete(key);
    if (message.ok) pending.resolve(message);
    else pending.reject(new Error(message.error || 'commanderd request failed'));
  }

  _onClose(error) {
    // A close before readiness must settle the startup wait even when the
    // shutdown was intentional; otherwise start() hangs until its timer.
    this._rejectReady?.(error || new Error('commanderd supervisor closed'));
    this._resolveReady = null;
    this._rejectReady = null;
    for (const pending of this.pending.values()) {
      pending.reject(error || new Error('commanderd supervisor closed'));
    }
    this.pending.clear();
    this.child = null;
    this.ready = null;
  }

  async request(action, payload = {}, { timeoutMs = this.requestTimeoutMs } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error('timeoutMs must be a positive number');
    }
    await this.start();
    const child = this.child;
    if (!child?.stdin || child.stdin.destroyed) throw new Error('commanderd supervisor stdin unavailable');
    const id = String(this.nextId++);
    const promise = new Promise((resolve, reject) => {
      // A supervisor that stalls without answering must not wedge the caller
      // (e.g. a blocked _watch) forever; reject and drop the pending entry.
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        this.pending.delete(id);
        pending?.reject(
          new Error(`commanderd request '${action}' timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
    try {
      child.stdin.write(`${JSON.stringify({ id, action, ...payload })}\n`, (error) => {
        if (!error) return;
        const pending = this.pending.get(id);
        this.pending.delete(id);
        pending?.reject(error);
      });
    } catch (error) {
      const pending = this.pending.get(id);
      this.pending.delete(id);
      pending?.reject(error);
    }
    return promise;
  }

  async spawn(prepared) {
    const response = await this.request('spawn', prepared);
    return response.snapshot;
  }

  async snapshot(jobId, { includeOutput = true, timeoutMs } = {}) {
    const payload = { job_id: jobId };
    if (includeOutput === false) payload.include_output = false;
    const response = await this.request(
      'snapshot',
      payload,
      timeoutMs == null ? undefined : { timeoutMs },
    );
    return response.snapshot;
  }

  async cancel(jobId, options) {
    const response = await this.request('cancel', { job_id: jobId }, options);
    return response.snapshot;
  }

  async writeStdin(jobId, input) {
    const response = await this.request('stdin', { job_id: jobId, input });
    return response.snapshot;
  }

  async closeStdin(jobId) {
    const response = await this.request('stdin_close', { job_id: jobId });
    return response.snapshot;
  }

  async recordTask(task) {
    await this.request('task', task);
  }

  async runtime() {
    const response = await this.request('runtime');
    return response.runtime;
  }

  async close() {
    if (this.closed) return;
    const child = this.child;
    if (!child || child.exitCode != null) {
      this.closed = true;
      return;
    }
    this.closing = true;
    try {
      await this.request('shutdown', {}, {
        timeoutMs: Math.min(this.requestTimeoutMs, this.shutdownTimeoutMs),
      });
    } catch {
      // Process may already be gone; startup reconciliation covers native orphans.
      // A supervisor that ignores shutdown must not outlive the gateway.
      if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL');
    }
    this.closed = true;
    if (child.stdin && !child.stdin.destroyed) child.stdin.end();
  }

  killForTest(signal = 'SIGKILL') {
    this.child?.kill(signal);
  }
}
