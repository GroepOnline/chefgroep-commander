import { SandboxProvider, TargetPolicyError, TargetProvisionError } from './provider.js';

const NAME = /^[a-zA-Z][a-zA-Z0-9._-]{0,62}$/;
const MAX_OUTPUT_BYTES = 64 * 1024;
const STATES = Object.freeze({
  running: 'started',
  paused: 'paused',
  sleeping: 'stopped',
  failed: 'error',
  terminated: 'destroyed',
});

function requireTarget(target) {
  const id = target?.provider_ref?.id;
  if (target?.provider !== 'sail' || typeof id !== 'string' || !id.trim()) {
    throw new TargetPolicyError('Sail target requires an explicit provider_ref.id');
  }
  return id;
}

async function bounded(promise, milliseconds, message) {
  let timer;
  const deadline = Date.now() + milliseconds;
  try {
    const result = await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new TargetPolicyError(message)), Math.max(0, milliseconds));
      }),
    ]);
    if (Date.now() >= deadline) throw new TargetPolicyError(message);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function closeHandle(proc) {
  try {
    proc?.close?.();
  } catch {
    /* Preserve operation/cancellation evidence. */
  }
}

async function cancelHandle(proc) {
  try {
    if (typeof proc?.cancel !== 'function') throw new Error('missing cancellation');
    await bounded(
      Promise.resolve().then(() => proc.cancel({ force: true })),
      1000,
      'Sail cancellation deadline exceeded; reconciliation required'
    );
  } catch {
    throw new TargetPolicyError('Sail command cancellation is unverified; reconciliation required');
  } finally {
    closeHandle(proc);
  }
}

async function collect(stream, budget) {
  stream = typeof stream?.raw === 'function' ? stream.raw() : stream;
  if (!stream?.[Symbol.asyncIterator])
    throw new TargetPolicyError('Sail output stream is unavailable');
  const chunks = [];
  for await (const chunk of stream) {
    if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
      throw new TargetPolicyError('Sail returned an invalid output chunk');
    }
    const size = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
    if (size > budget.remaining)
      throw new TargetPolicyError('Sail command output exceeds bounded result limit');
    budget.remaining -= size;
    chunks.push(Buffer.from(chunk));
  }
  // Decode once: UTF-8 characters may cross native stream chunk boundaries.
  return Buffer.concat(chunks).toString('utf8');
}

/** Optional, disposable CI shells. Repository/bootstrap provisioning stays closed. */
export class SailSandboxProvider extends SandboxProvider {
  #appPromise;
  #pending = new Set();
  #uncertain = new Set();

  constructor({ sdk, app, apiKey, deadlineMs = 30_000 }) {
    super('sail');
    if (
      ![
        sdk?.Client?.fromConfig,
        sdk?.App?.find,
        sdk?.Sailbox?.create,
        sdk?.Sailbox?.get,
        sdk?.Sailbox?.listPage,
      ].every((fn) => typeof fn === 'function')
    ) {
      throw new TypeError(
        'Sail SDK must implement Client, App.find and Sailbox create/get/listPage'
      );
    }
    if (typeof apiKey !== 'string' || !apiKey.trim())
      throw new TargetPolicyError('Sail service API key is required');
    if (typeof app !== 'string' || !NAME.test(app))
      throw new TargetPolicyError('Sail application name is required');
    if (!Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 120_000)
      throw new TargetPolicyError('Sail provisioning deadline must be 1..120000 ms');
    this.sdk = sdk;
    this.app = app;
    // Every SDK call that can stall is bounded by this deadline; a stalled
    // provisioning request must fail instead of hanging the caller.
    this.deadlineMs = deadlineMs;
    // Explicit configuration; never use the SDK default client/environment resolver.
    this.client = sdk.Client.fromConfig({ apiKey });
  }

  async #application() {
    this.#appPromise ??= bounded(
      this.sdk.App.find(this.app, { client: this.client, mintIfMissing: false }),
      this.deadlineMs,
      'Sail app lookup deadline exceeded',
    )
      .then((app) => {
        if (typeof app?.id !== 'string' || !app.id || app.name !== this.app) {
          throw new TargetPolicyError('Sail application identity could not be verified');
        }
        return app;
      })
      .catch((error) => {
        this.#appPromise = undefined;
        throw error;
      });
    return this.#appPromise;
  }

  async prepare(request) {
    if (request?.provider !== 'sail') throw new TargetPolicyError('Sail provider mismatch');
    if (request.disposable !== true)
      throw new TargetPolicyError('Sail targets must be explicitly disposable');
    if (request.profile !== 'ci')
      throw new TargetPolicyError('Sail currently admits the ci profile only');
    if (typeof request.name !== 'string' || !NAME.test(request.name))
      throw new TargetPolicyError('Sail target name is invalid');
    if (
      !Number.isInteger(request.ttl_minutes) ||
      request.ttl_minutes < 1 ||
      request.ttl_minutes > 1440
    ) {
      throw new TargetPolicyError('Sail ttl_minutes must be an integer between 1 and 1440');
    }
    if (request.workspace || request.bootstrap || request.secret_refs?.length) {
      throw new TargetPolicyError('Sail repository/bootstrap/secret provisioning is not verified');
    }
    if (this.#pending.has(request.name) || this.#uncertain.has(request.name)) {
      throw new TargetPolicyError('Sail target creation requires reconciliation before retrying');
    }
    this.#pending.add(request.name);
    let box;
    let verifiedBox;
    let creating = false;
    try {
      const app = await this.#application();
      // Provisioning is the one unbounded step: a stalled Sail API would leave
      // prepare pending forever, keep the name reserved, and hang the caller.
      const page = await bounded(
        this.sdk.Sailbox.listPage({
          appId: app.id,
          name: request.name,
          limit: 1,
          offset: 0,
          client: this.client,
        }),
        this.deadlineMs,
        'Sail name lookup deadline exceeded'
      );
      if (!Array.isArray(page?.items))
        throw new TargetPolicyError('Sail name lookup could not be verified');
      if (page.items.length || page.hasMore || page.total > 0) {
        throw new TargetPolicyError('Sail target already exists; reconcile before retrying');
      }
      creating = true;
      box = await bounded(
        this.sdk.Sailbox.create({
          app,
          name: request.name,
          maxLifetimeSeconds: request.ttl_minutes * 60,
          client: this.client,
        }),
        this.deadlineMs,
        'Sail create deadline exceeded; reconciliation required'
      );
      const id = box?.sailboxId;
      if (typeof id !== 'string' || !id.trim())
        throw new TargetPolicyError('Sail create returned no sandbox identifier');
      const fresh = await this.#get({ provider: 'sail', provider_ref: { id }, name: request.name });
      verifiedBox = fresh;
      const expires = fresh.expiresAt?.getTime?.();
      const remaining = expires - Date.now();
      if (
        fresh.status !== 'running' ||
        !Number.isFinite(remaining) ||
        remaining <= 0 ||
        remaining > request.ttl_minutes * 60_000 + 1000
      ) {
        throw new TargetPolicyError(
          'Sail create did not verify a running sandbox with a bounded lifetime'
        );
      }
      return {
        provider_ref: { id },
        name: request.name,
        state: 'started',
        capabilities: ['lifecycle.pause', 'lifecycle.resume', 'execution.command'],
        lifecycle_capabilities: ['lifecycle.pause', 'lifecycle.resume'],
        execution_capabilities: ['execution.command'],
        evidence: {
          provider: 'sail',
          request_id: request.request_id,
          verified_identity: true,
          expires_at: fresh.expiresAt.toISOString(),
        },
      };
    } catch (error) {
      if (!creating) throw error;
      let cleanup = 'manual-reconciliation-required';
      // A mismatched or unreadable identity is never authority to terminate.
      if (verifiedBox && typeof verifiedBox.terminate === 'function') {
        try {
          await bounded(verifiedBox.terminate(), 5000, 'Sail cleanup deadline exceeded');
          const removed = await bounded(
            this.#get({
              provider: 'sail',
              provider_ref: { id: verifiedBox.sailboxId },
              name: request.name,
            }),
            5000,
            'Sail cleanup readback deadline exceeded'
          );
          cleanup = removed.status === 'terminated' ? 'succeeded' : 'failed';
        } catch {
          cleanup = 'failed';
        }
      }
      if (cleanup !== 'succeeded') this.#uncertain.add(request.name);
      throw new TargetProvisionError({ provider: 'sail', stage: 'create-verification', cleanup });
    } finally {
      this.#pending.delete(request.name);
    }
  }

  async #get(target) {
    const id = requireTarget(target);
    const app = await this.#application();
    const box = await bounded(
      this.sdk.Sailbox.get(id, { client: this.client }),
      this.deadlineMs,
      'Sail sandbox lookup deadline exceeded'
    );
    if (
      box?.sailboxId !== id ||
      box.appId !== app.id ||
      (target.name !== undefined && box.name !== target.name)
    ) {
      throw new TargetPolicyError('Sail sandbox identity does not match the target application');
    }
    return box;
  }

  async status(target) {
    const box = await this.#get(target);
    return { state: STATES[box.status] ?? 'unknown', provider_ref: { id: requireTarget(target) } };
  }

  async #transition(target, operation, expected) {
    const box = await this.#get(target);
    await bounded(
      Promise.resolve().then(() => box[operation]()),
      this.deadlineMs,
      'Sail lifecycle transition deadline exceeded: ' + operation
    );
    const result = await this.status(target);
    if (result.state !== expected)
      throw new TargetPolicyError('Sail lifecycle transition was not verified: ' + operation);
    return result;
  }

  pause(target) {
    return this.#transition(target, 'pause', 'paused');
  }
  stop(target) {
    return this.pause(target);
  }
  resume(target) {
    return this.#transition(target, 'resume', 'started');
  }
  start(target) {
    return this.resume(target);
  }
  async destroy(target) {
    if (target?.disposable !== true)
      throw new TargetPolicyError('destroy requires a disposable target');
    return this.#transition(target, 'terminate', 'destroyed');
  }

  async executeCommand(target, request) {
    if (
      !Array.isArray(request?.command) ||
      !request.command.length ||
      request.command.some((part) => typeof part !== 'string' || !part || part.includes('\0'))
    ) {
      throw new TargetPolicyError('Sail command must be a non-empty argv array');
    }
    const timeoutMs = request.timeout_ms ?? 30_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
      throw new TargetPolicyError('Sail command timeout_ms must be between 1 and 300000');
    }
    const deadline = Date.now() + timeoutMs;
    const box = await bounded(
      this.#get(target),
      timeoutMs,
      'Sail command lookup deadline exceeded'
    );
    if (box.status !== 'running')
      throw new TargetPolicyError('Sail command requires a running sandbox');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new TargetPolicyError('Sail command deadline exceeded');
    const starting = Promise.resolve().then(() =>
      box.exec(request.command, {
        timeoutSeconds: Math.ceil(remaining / 1000),
        outputBufferBytes: MAX_OUTPUT_BYTES,
        outputMode: 'auto',
      })
    );
    let proc;
    let closed = false;
    try {
      proc = await bounded(
        starting,
        remaining,
        'Sail command start deadline exceeded; reconciliation required'
      );
      if (
        typeof proc?.wait !== 'function' ||
        typeof proc.cancel !== 'function' ||
        typeof proc.close !== 'function'
      ) {
        throw new TargetPolicyError('Sail command handle does not support bounded execution');
      }
      const budget = { remaining: MAX_OUTPUT_BYTES };
      const [stdout, stderr, result] = await bounded(
        Promise.all([collect(proc.stdout, budget), collect(proc.stderr, budget), proc.wait()]),
        deadline - Date.now(),
        'Sail command deadline exceeded'
      );
      if (!Number.isInteger(result?.exitCode) || result.stdoutTruncated || result.stderrTruncated) {
        throw new TargetPolicyError('Sail command result is incomplete');
      }
      if (Date.now() >= deadline) throw new TargetPolicyError('Sail command deadline exceeded');
      return {
        status: 'exited',
        exit_code: result.exitCode,
        stdout,
        stderr,
        timed_out: result.timedOut === true,
        provider_ref: { id: requireTarget(target) },
      };
    } catch (error) {
      if (proc) {
        closed = true;
        await cancelHandle(proc);
      } else {
        // A start RPC can finish after the local deadline. Reap that late handle;
        // until then the error explicitly requires operator reconciliation.
        void starting.then(cancelHandle).catch(() => {});
      }
      throw error;
    } finally {
      if (!closed) closeHandle(proc);
    }
  }

  snapshot() {
    throw new TargetPolicyError('Sail snapshots are not admitted yet');
  }
  fork() {
    throw new TargetPolicyError('Sail fork is not admitted yet');
  }
}
