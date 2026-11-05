import { SandboxProvider, TargetPolicyError } from './provider.js';

const NAME = /^[a-zA-Z][a-zA-Z0-9._-]{0,62}$/;
const MAX_OUTPUT_BYTES = 64 * 1024;

function requireTarget(target) {
  const id = target?.provider_ref?.id;
  if (target?.provider !== 'sail' || typeof id !== 'string' || !id.trim()) {
    throw new TargetPolicyError('Sail target requires an explicit provider_ref.id');
  }
  return id;
}

async function collect(stream) {
  let output = '';
  if (!stream) return output;
  for await (const chunk of stream) {
    output += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    if (Buffer.byteLength(output) > MAX_OUTPUT_BYTES) {
      throw new TargetPolicyError('Sail command output exceeds bounded result limit');
    }
  }
  return output;
}

/**
 * Optional Sailboxes target provider. No credentials are accepted from callers.
 * Intentionally limited to explicitly disposable shells until Commander bootstrap,
 * repository materialization and durable resume have separate acceptance evidence.
 */
export class SailSandboxProvider extends SandboxProvider {
  constructor({ sdk, app, apiKey }) {
    super('sail');
    if (!sdk?.Sailbox?.create || !sdk?.Sailbox?.get) {
      throw new TypeError('Sail SDK must implement Sailbox.create and Sailbox.get');
    }
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new TargetPolicyError('Sail service API key is required');
    }
    if (typeof app !== 'string' || !app.trim()) {
      throw new TargetPolicyError('Sail application identifier is required');
    }
    this.sdk = sdk;
    this.app = app;
    this.client = sdk.Client.fromConfig({ apiKey });
  }

  async prepare(request) {
    if (request.provider !== 'sail') throw new TargetPolicyError('Sail provider mismatch');
    if (request.disposable !== true) throw new TargetPolicyError('Sail targets must be explicitly disposable');
    if (request.profile !== 'ci') throw new TargetPolicyError('Sail currently admits the ci profile only');
    if (!NAME.test(request.name)) throw new TargetPolicyError('Sail target name is invalid');
    if (request.workspace || request.bootstrap || request.secret_refs?.length) {
      throw new TargetPolicyError('Sail repository/bootstrap/secret provisioning is not verified');
    }
    // This initial adapter deliberately never adopts an existing named sandbox.
    // Fail closed instead of creating a second sandbox on an ambiguous retry.
    let existing;
    try {
      existing = await this.sdk.Sailbox.get(request.name, { app: this.app, client: this.client });
    } catch (error) {
      if (error?.code !== 'NotFound') throw error;
    }
    if (existing) throw new TargetPolicyError('Sail target already exists; reconcile before retrying');
    const box = await this.sdk.Sailbox.create({
      app: this.app, name: request.name, client: this.client,
    });
    const id = box?.info?.sailboxId;
    if (typeof id !== 'string' || !id) {
      throw new TargetPolicyError('Sail create did not return a verifiable sandbox identifier; manual reconciliation required');
    }
    return {
      provider_ref: { id },
      name: request.name,
      state: 'started',
      capabilities: ['lifecycle.pause', 'lifecycle.resume', 'execution.command'],
      lifecycle_capabilities: ['lifecycle.pause', 'lifecycle.resume'],
      execution_capabilities: ['execution.command'],
      evidence: { provider: 'sail', request_id: request.request_id, verified_identity: true },
    };
  }

  async #get(target) {
    return this.sdk.Sailbox.get(requireTarget(target), { client: this.client });
  }

  async status(target) {
    const box = await this.#get(target);
    return { state: String(box?.info?.status ?? 'unknown').toLowerCase(), provider_ref: { id: requireTarget(target) } };
  }

  async pause(target) {
    const box = await this.#get(target);
    await box.pause();
    return { state: 'paused', provider_ref: { id: requireTarget(target) } };
  }

  async stop(target) { return this.pause(target); }

  async resume(target) {
    const box = await this.#get(target);
    await box.resume();
    return { state: 'started', provider_ref: { id: requireTarget(target) } };
  }

  async start(target) { return this.resume(target); }

  async destroy(target) {
    if (target?.disposable !== true) throw new TargetPolicyError('destroy requires a disposable target');
    const box = await this.#get(target);
    await box.terminate();
    return { state: 'destroyed', provider_ref: { id: requireTarget(target) } };
  }

  async executeCommand(target, request) {
    if (!Array.isArray(request?.command) || request.command.length === 0 ||
        request.command.some((part) => typeof part !== 'string' || !part)) {
      throw new TargetPolicyError('Sail command must be a non-empty argv array');
    }
    const box = await this.#get(target);
    const process = await box.exec(request.command);
    const [stdout, stderr, result] = await Promise.all([
      collect(process.stdout), collect(process.stderr), process.wait(),
    ]);
    return {
      status: 'exited', exit_code: result.exitCode, stdout, stderr,
      provider_ref: { id: requireTarget(target) },
    };
  }

  snapshot() { throw new TargetPolicyError('Sail snapshots are not admitted yet'); }
  fork() { throw new TargetPolicyError('Sail fork is not admitted yet'); }
}
