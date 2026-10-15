import { createHash, randomUUID } from 'node:crypto';
import { SandboxProvider, TargetPolicyError } from './provider.js';
import { sandboxProfile } from './profiles.js';

const SANDBOX_ID = /^sbx_[A-Za-z0-9_-]+$/;
const OPERATION_ID = /^op_[A-Za-z0-9_-]+$/;
const SUPPORTED_PROFILES = new Set(['agent-minimal', 'agent-code', 'ci', 'infra', 'full']);

export class SpaceConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SpaceConfigError';
  }
}

export class SpaceApiError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SpaceApiError';
  }
}

function sandboxId(target) {
  const id = target?.provider_ref?.id;
  if (typeof id !== 'string' || !SANDBOX_ID.test(id)) {
    throw new TargetPolicyError('SPACE target needs a valid provider_ref.id');
  }
  return id;
}

function idempotencyKey(requestId) {
  return createHash('sha256').update('chefgroep-space:' + requestId).digest('hex');
}

function validatedConfiguration(env) {
  if (env.COMMANDER_SPACE_TARGETS !== '1') {
    throw new SpaceConfigError('COMMANDER_SPACE_TARGETS=1 is required');
  }
  const token = String(env.SPACE_API_TOKEN || '').trim();
  if (token.length < 20 || /\s/.test(token)) {
    throw new SpaceConfigError('SPACE_API_TOKEN is missing or invalid');
  }
  const template = String(env.SPACE_TEMPLATE || '').trim();
  if (!/^[A-Za-z0-9._:@+-]{1,180}$/.test(template) || /:latest$/i.test(template)) {
    throw new SpaceConfigError('SPACE_TEMPLATE must be an explicit, non-latest template reference');
  }
  let url;
  try {
    url = new URL(String(env.SPACE_API_URL || ''));
  } catch {
    throw new SpaceConfigError('SPACE_API_URL must be configured');
  }
  if (url.username || url.password || url.search || url.hash ||
    !['/', '/api', '/api/'].includes(url.pathname)) {
    throw new SpaceConfigError('SPACE_API_URL must be an API origin without credentials or query');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new SpaceConfigError('SPACE_API_URL must use HTTPS outside loopback');
  }
  const approved = String(env.COMMANDER_SPACE_APPROVED_API_HOSTS || '')
    .split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (approved.some((host) => /[/?#@*]/.test(host) || host.includes('://'))) {
    throw new SpaceConfigError('COMMANDER_SPACE_APPROVED_API_HOSTS must contain exact hostnames');
  }
  if (!loopback && !approved.includes(url.hostname.toLowerCase())) {
    throw new SpaceConfigError('SPACE_API_URL host is not explicitly approved');
  }
  return { apiUrl: url.href.replace(/\/$/, ''), token, template };
}

export class SpaceHttpClient {
  #token;
  #fetchImpl;
  constructor({ apiUrl, token, fetchImpl = globalThis.fetch }) {
    if (typeof fetchImpl !== 'function') throw new TypeError('SPACE fetch transport required');
    this.apiUrl = apiUrl;
    this.#token = token;
    this.#fetchImpl = fetchImpl;
  }

  async request(method, path, { body, key } = {}) {
    if (!/^\/v1\/[A-Za-z0-9_/:?-]+$/.test(path)) throw new TypeError('invalid SPACE API path');
    const headers = { Authorization: 'Bearer ' + this.#token, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (key) headers['Idempotency-Key'] = key;
    let response;
    try {
      response = await this.#fetchImpl(this.apiUrl + path, {
        method, headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new SpaceApiError('SPACE API transport failed; inspect state before retrying');
    }
    if (!response.ok) throw new SpaceApiError('SPACE API returned HTTP ' + response.status);
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new SpaceApiError('SPACE API returned invalid JSON');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new SpaceApiError('SPACE API returned an invalid response');
    }
    return payload;
  }

  create(body, key) { return this.request('POST', '/v1/sandboxes', { body, key }); }
  get(id) { return this.request('GET', '/v1/sandboxes/' + id); }
  operation(id) { return this.request('GET', '/v1/operations/' + id); }
  lifecycle(id, action, key) {
    return this.request('POST', '/v1/sandboxes/' + id + ':' + action, { key });
  }
  delete(id, key) { return this.request('DELETE', '/v1/sandboxes/' + id, { key }); }
}

export class SpaceSandboxProvider extends SandboxProvider {
  constructor({ client, template, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollMs = 500, maxPolls = 120 } = {}) {
    super('space');
    if (!client || ['create', 'get', 'operation', 'lifecycle', 'delete'].some((m) => typeof client[m] !== 'function')) {
      throw new TypeError('SPACE client must implement lifecycle HTTP methods');
    }
    if (typeof template !== 'string' || !template || /:latest$/i.test(template)) {
      throw new TypeError('SPACE needs a pinned template');
    }
    if (typeof sleep !== 'function' || !Number.isInteger(pollMs) || pollMs < 0 ||
      !Number.isInteger(maxPolls) || maxPolls < 1 || maxPolls > 240) {
      throw new TypeError('invalid SPACE operation polling configuration');
    }
    this.client = client;
    this.template = template;
    this.sleep = sleep;
    this.pollMs = pollMs;
    this.maxPolls = maxPolls;
  }

  async waitOperation(id) {
    if (typeof id !== 'string' || !OPERATION_ID.test(id)) {
      throw new SpaceApiError('SPACE response lacks an operation id');
    }
    for (let i = 0; i < this.maxPolls; i += 1) {
      const result = await this.client.operation(id);
      const state = String(result.status || result.state || '').toLowerCase();
      if (state === 'succeeded') return result;
      if (['failed', 'cancelled', 'canceled'].includes(state)) {
        throw new SpaceApiError('SPACE operation did not succeed');
      }
      if (i + 1 < this.maxPolls) await this.sleep(this.pollMs);
    }
    throw new SpaceApiError('SPACE operation timed out; inspect before retrying');
  }

  async prepare(request) {
    if (request.disposable !== true) {
      throw new TargetPolicyError('SPACE M5 rollout only supports explicitly disposable targets');
    }
    if (!SUPPORTED_PROFILES.has(request.profile)) {
      throw new TargetPolicyError('SPACE profile is not supported or lacks verified desktop readiness');
    }
    if (request.workspace || request.bootstrap || request.secret_refs?.length) {
      throw new TargetPolicyError('SPACE bootstrap, repository materialization and secrets are not yet verified');
    }
    const profile = sandboxProfile(request.profile);
    const labels = request.labels || {};
    if (Object.entries(labels).some(([key, value]) =>
      !/^[a-zA-Z0-9_.-]{1,64}$/.test(key) || typeof value !== 'string' || value.length > 200)) {
      throw new TargetPolicyError('SPACE labels must be bounded text metadata');
    }
    const body = {
      template: this.template,
      runtime: 'fc',
      name: request.name,
      metadata: { ...labels, commander_request_id: request.request_id, commander_profile: request.profile },
    };
    if (profile.resources) {
      body.resources = {
        vcpu: profile.resources.cpu,
        memory_mib: profile.resources.memory * 1024,
        disk_mib: profile.resources.disk * 1024,
      };
    }
    const result = await this.client.create(body, idempotencyKey(request.request_id));
    if (!SANDBOX_ID.test(String(result.sandbox_id || ''))) {
      throw new SpaceApiError('SPACE create response lacks a sandbox id');
    }
    await this.waitOperation(result.operation_id);
    const sandbox = await this.client.get(result.sandbox_id);
    const state = String(sandbox.status || sandbox.state || 'unknown').toLowerCase();
    if (state !== 'running') throw new SpaceApiError('SPACE sandbox not running after create operation');
    return {
      name: request.name,
      state,
      capabilities: ['lifecycle.pause', 'lifecycle.resume'],
      provider_ref: { id: result.sandbox_id },
      resources: null,
      desired_resources: profile.resources ? { ...profile.resources } : null,
      evidence: {
        provider: 'space',
        request_id: request.request_id,
        operation_id: result.operation_id,
        template: this.template,
        runtime: 'fc',
        ttl_enforced: false,
        execution_ready: false,
      },
    };
  }

  async status(target) {
    const result = await this.client.get(sandboxId(target));
    return { state: String(result.status || result.state || 'unknown').toLowerCase() };
  }

  async mutate(target, action) {
    const id = sandboxId(target);
    const result = action === 'delete'
      ? await this.client.delete(id, randomUUID())
      : await this.client.lifecycle(id, action, randomUUID());
    await this.waitOperation(result.operation_id);
    return { operation_id: result.operation_id, action, verified: true };
  }

  start(target) { return this.mutate(target, 'wake'); }
  resume(target) { return this.mutate(target, 'wake'); }
  pause(target) { return this.mutate(target, 'pause'); }
  stop(target) { return this.mutate(target, 'suspend'); }
  async destroy(target) {
    if (target?.disposable !== true) throw new TargetPolicyError('SPACE destroy requires a disposable target');
    return this.mutate(target, 'delete');
  }
  snapshot() { throw new TargetPolicyError('SPACE snapshots are not yet part of the reviewed provider contract'); }
  fork() { throw new TargetPolicyError('SPACE fork is not yet part of the reviewed provider contract'); }
}

export function createSpaceSandboxProvider({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const config = validatedConfiguration(env);
  return new SpaceSandboxProvider({
    client: new SpaceHttpClient({ apiUrl: config.apiUrl, token: config.token, fetchImpl }),
    template: config.template,
  });
}
