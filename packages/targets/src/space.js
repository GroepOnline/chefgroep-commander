import { createHash } from 'node:crypto';
import { SandboxProvider, TargetPolicyError } from './provider.js';
import { sandboxProfile } from './profiles.js';
import { SpaceCommandExecutor, SpaceEventStream } from './space-execution.js';

const SANDBOX_ID = /^sbx_[A-Za-z0-9_-]+$/;
const OPERATION_ID = /^op_[A-Za-z0-9_-]+$/;
const SUPPORTED_PROFILES = new Set(['agent-minimal', 'agent-code', 'ci', 'infra', 'full']);
const MUTABLE_TEMPLATE_TAGS = new Set([
  'latest',
  'main',
  'master',
  'head',
  'edge',
  'nightly',
  'dev',
  'develop',
  'canary',
  'stable',
  'current',
  'next',
  'rolling',
  'trunk',
  'default',
  'prod',
  'production',
  'staging',
  'release',
]);

export const SPACE_LIFECYCLE_CAPABILITIES = Object.freeze([
  'lifecycle.pause',
  'lifecycle.resume',
]);
export const SPACE_EXECUTION_CAPABILITIES = Object.freeze([]);

const EXPECTED_ACTION_STATES = Object.freeze({
  create: Object.freeze(['running']),
  wake: Object.freeze(['running']),
  pause: Object.freeze(['paused']),
  suspend: Object.freeze(['suspended', 'stopped']),
  delete: Object.freeze(['deleted', 'terminated', 'destroyed']),
});

export class SpaceConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SpaceConfigError';
    this.code = 'SPACE_CONFIG_INVALID';
  }
}

export class SpaceApiError extends Error {
  constructor(message, { code = 'SPACE_API_ERROR', statusCode = null, operationId = null, sandboxId = null } = {}) {
    super(message);
    this.name = 'SpaceApiError';
    this.code = code;
    this.statusCode = statusCode;
    this.operationId = operationId;
    this.sandboxId = sandboxId;
    this.verified = false;
  }
}

export class SpaceAmbiguousResultError extends SpaceApiError {
  constructor(message, details = {}) {
    super(message, { ...details, code: details.code || 'SPACE_AMBIGUOUS_RESULT' });
    this.name = 'SpaceAmbiguousResultError';
    this.ambiguous = true;
    this.recoveryRequired = true;
    this.verified = false;
  }
}

export class SpaceOperationTimeoutError extends SpaceApiError {
  constructor(message, details = {}) {
    super(message, { ...details, code: details.code || 'SPACE_OPERATION_TIMEOUT' });
    this.name = 'SpaceOperationTimeoutError';
    this.timeout = true;
    this.ambiguous = true;
    this.recoveryRequired = true;
    this.verified = false;
  }
}

export class SpaceRecoveryRequiredError extends SpaceApiError {
  constructor(message, details = {}) {
    super(message, { ...details, code: details.code || 'SPACE_RECOVERY_REQUIRED' });
    this.name = 'SpaceRecoveryRequiredError';
    this.recoveryRequired = true;
    this.action = details.action ?? null;
    this.observedState = details.observedState ?? null;
    this.expectedStates = details.expectedStates ? Object.freeze([...details.expectedStates]) : null;
    this.verified = false;
  }
}

export function validateSpaceTemplate(rawTemplate) {
  const template = typeof rawTemplate === 'string' ? rawTemplate.trim() : '';
  if (
    !template ||
    template.length > 180 ||
    !/^[A-Za-z0-9._:@+/-]{1,180}$/.test(template) ||
    template.includes('..')
  ) {
    throw new SpaceConfigError('SPACE_TEMPLATE must be an explicit, pinned template reference');
  }
  const atIndex = template.indexOf('@');
  const refPart = atIndex === -1 ? template : template.slice(0, atIndex);
  const digestPart = atIndex === -1 ? null : template.slice(atIndex + 1);
  if (digestPart !== null && !/^sha256:[a-f0-9]{64}$/i.test(digestPart)) {
    throw new SpaceConfigError('SPACE_TEMPLATE digest must be an immutable @sha256:<64-hex> reference');
  }
  if (!refPart || refPart.startsWith(':') || refPart.endsWith(':')) {
    throw new SpaceConfigError('SPACE_TEMPLATE must include a valid template name and pinned tag or digest');
  }
  const colonIndex = refPart.lastIndexOf(':');
  const namePart = colonIndex === -1 ? refPart : refPart.slice(0, colonIndex);
  const tagPart = colonIndex === -1 ? null : refPart.slice(colonIndex + 1);
  if (!namePart || MUTABLE_TEMPLATE_TAGS.has(namePart.toLowerCase())) {
    throw new SpaceConfigError('SPACE_TEMPLATE name must not be a mutable alias');
  }
  if (tagPart === null && digestPart === null) {
    throw new SpaceConfigError('SPACE_TEMPLATE must not use an unpinned bare template name');
  }
  if (tagPart !== null) {
    if (!tagPart || MUTABLE_TEMPLATE_TAGS.has(tagPart.toLowerCase())) {
      throw new SpaceConfigError('SPACE_TEMPLATE must be an explicit, non-latest pinned template reference');
    }
    if (digestPart === null && !/[0-9]/.test(tagPart)) {
      throw new SpaceConfigError('SPACE_TEMPLATE tag without @sha256 digest must pin an explicit version');
    }
  }
  return template;
}

export function spaceIdempotencyKey({
  owner = 'default',
  operation,
  requestId,
  targetId = '',
  template = '',
  profile = '',
} = {}) {
  const normalizedOwner = typeof owner === 'string' ? owner.trim() : '';
  const normalizedOp = typeof operation === 'string' ? operation.trim().toLowerCase() : '';
  const normalizedRequest = typeof requestId === 'string' ? requestId.trim() : '';
  const normalizedTarget = typeof targetId === 'string' ? targetId.trim() : '';
  if (!normalizedOwner) {
    throw new TargetPolicyError('SPACE idempotency key requires a non-empty owner principal');
  }
  if (!normalizedOp || !EXPECTED_ACTION_STATES[normalizedOp]) {
    throw new TargetPolicyError('SPACE idempotency key requires a valid lifecycle operation');
  }
  if (!normalizedRequest) {
    throw new TargetPolicyError('SPACE idempotency key requires a deterministic request_id');
  }
  if (normalizedOp !== 'create' && !SANDBOX_ID.test(normalizedTarget)) {
    throw new TargetPolicyError('SPACE lifecycle idempotency key requires a valid sandbox target id');
  }
  const canonical = [
    'chefgroep-space-v1',
    normalizedOwner,
    normalizedOp,
    normalizedTarget,
    normalizedRequest,
    String(template || '').trim(),
    String(profile || '').trim(),
  ].join('\0');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function sandboxId(target) {
  const id = target?.provider_ref?.id;
  if (typeof id !== 'string' || !SANDBOX_ID.test(id)) {
    throw new TargetPolicyError('SPACE target needs a valid provider_ref.id');
  }
  return id;
}

function resolveOwnerPrincipal(source, fallback = 'default') {
  const raw =
    source?.owner_principal ??
    source?.principal_id ??
    source?.owner ??
    source?.labels?.owner ??
    source?.evidence?.owner_principal ??
    fallback;
  const owner = typeof raw === 'string' ? raw.trim() : '';
  if (!owner || owner.length > 128 || /\s/.test(owner)) {
    throw new TargetPolicyError('SPACE owner_principal must be a bounded non-empty identifier');
  }
  return owner;
}

function resolveMutationRequestId(target, options) {
  const raw = options?.request_id ?? target?.request_id ?? target?.evidence?.request_id ?? '';
  const requestId = typeof raw === 'string' ? raw.trim() : '';
  if (!requestId) {
    throw new TargetPolicyError('SPACE lifecycle mutation requires a deterministic request_id');
  }
  return requestId;
}

function validatedConfiguration(env) {
  if (env.COMMANDER_SPACE_TARGETS !== '1') {
    throw new SpaceConfigError('COMMANDER_SPACE_TARGETS=1 is required');
  }
  const token = String(env.SPACE_API_TOKEN || '').trim();
  if (token.length < 20 || /\s/.test(token)) {
    throw new SpaceConfigError('SPACE_API_TOKEN is missing or invalid');
  }
  const template = validateSpaceTemplate(env.SPACE_TEMPLATE);
  let url;
  try {
    url = new URL(String(env.SPACE_API_URL || ''));
  } catch {
    throw new SpaceConfigError('SPACE_API_URL must be configured');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['/', '/api', '/api/'].includes(url.pathname)
  ) {
    throw new SpaceConfigError('SPACE_API_URL must be an API origin without credentials or query');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new SpaceConfigError('SPACE_API_URL must use HTTPS outside loopback');
  }
  const approved = String(env.COMMANDER_SPACE_APPROVED_API_HOSTS || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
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
    if (!/^\/v1\/[A-Za-z0-9_/:?&=%.-]+$/.test(path)) throw new TypeError('invalid SPACE API path');
    const isMutation = method !== 'GET';
    if (isMutation && (!key || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))) {
      throw new TargetPolicyError('SPACE mutations require a deterministic 64-char hex Idempotency-Key');
    }
    const headers = { Authorization: 'Bearer ' + this.#token, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (key) headers['Idempotency-Key'] = key;
    let response;
    try {
      response = await this.#fetchImpl(this.apiUrl + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new SpaceOperationTimeoutError('SPACE API request timed out; inspect state before retrying');
      }
      if (isMutation) {
        throw new SpaceAmbiguousResultError('SPACE API mutation transport failed; reconcile state before retrying');
      }
      throw new SpaceApiError('SPACE API transport failed; inspect state before retrying');
    }
    if (!response.ok) {
      if (isMutation && response.status >= 500) {
        throw new SpaceAmbiguousResultError('SPACE API returned HTTP ' + response.status + ' on mutation; reconcile before retrying', {
          statusCode: response.status,
        });
      }
      throw new SpaceApiError('SPACE API returned HTTP ' + response.status, {
        statusCode: response.status,
      });
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      if (isMutation) {
        throw new SpaceAmbiguousResultError('SPACE API returned invalid JSON on mutation');
      }
      throw new SpaceApiError('SPACE API returned invalid JSON');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      if (isMutation) {
        throw new SpaceAmbiguousResultError('SPACE API returned an ambiguous response shape on mutation');
      }
      throw new SpaceApiError('SPACE API returned an invalid response');
    }
    return payload;
  }

  create(body, key) {
    return this.request('POST', '/v1/sandboxes', { body, key });
  }
  get(id) {
    return this.request('GET', '/v1/sandboxes/' + id);
  }
  list({ cursor = null, limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
        (cursor != null && (typeof cursor !== 'string' || cursor.length > 512 || !cursor))) {
      throw new TypeError('invalid SPACE list pagination');
    }
    const query = '?limit=' + limit + (cursor === null ? '' : '&cursor=' + encodeURIComponent(cursor));
    return this.request('GET', '/v1/sandboxes' + query);
  }
  command(id, body, key) {
    if (!SANDBOX_ID.test(id)) throw new TargetPolicyError('invalid SPACE command target id');
    return this.request('POST', '/v1/sandboxes/' + id + '/commands', { body, key });
  }
  operation(id) {
    return this.request('GET', '/v1/operations/' + id);
  }
  lifecycle(id, action, key) {
    return this.request('POST', '/v1/sandboxes/' + id + ':' + action, { key });
  }
  delete(id, key) {
    return this.request('DELETE', '/v1/sandboxes/' + id, { key });
  }
}

export class SpaceSandboxProvider extends SandboxProvider {
  #verifyOwnership;
  #createIntents = new Map();

  constructor({
    client,
    template,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollMs = 500,
    maxPolls = 120,
    now = () => Date.now(),
    commandExecutor = null,
    verifyOwnership = null,
  } = {}) {
    super('space');
    if (
      !client ||
      ['create', 'get', 'operation', 'lifecycle', 'delete'].some((m) => typeof client[m] !== 'function')
    ) {
      throw new TypeError('SPACE client must implement lifecycle HTTP methods');
    }
    this.template = validateSpaceTemplate(template);
    if (
      typeof sleep !== 'function' ||
      !Number.isInteger(pollMs) ||
      pollMs < 0 ||
      !Number.isInteger(maxPolls) ||
      maxPolls < 1 ||
      maxPolls > 240
    ) {
      throw new TypeError('invalid SPACE operation polling configuration');
    }
    this.client = client;
    this.sleep = sleep;
    this.pollMs = pollMs;
    this.maxPolls = maxPolls;
    if (typeof now !== 'function' ||
      (commandExecutor && typeof commandExecutor.execute !== 'function') ||
      (verifyOwnership !== null && typeof verifyOwnership !== 'function')) {
      throw new TypeError('SPACE clock, command executor or ownership verifier is invalid');
    }
    this.now = now;
    this.commandExecutor = commandExecutor;
    this.#verifyOwnership = verifyOwnership;
  }

  async waitOperation(id, { action = 'operation', sandboxId: sbxId = null } = {}) {
    if (typeof id !== 'string' || !OPERATION_ID.test(id)) {
      throw new SpaceAmbiguousResultError('SPACE response lacks an operation id', {
        operationId: id ?? null,
        sandboxId: sbxId,
      });
    }
    for (let i = 0; i < this.maxPolls; i += 1) {
      const result = await this.client.operation(id);
      const state = String(result?.status || result?.state || '').toLowerCase();
      if (state === 'succeeded') return result;
      if (['failed', 'cancelled', 'canceled'].includes(state)) {
        throw new SpaceRecoveryRequiredError('SPACE operation did not succeed', {
          operationId: id,
          sandboxId: sbxId,
          action,
          observedState: state,
        });
      }
      if (i + 1 < this.maxPolls) await this.sleep(this.pollMs);
    }
    throw new SpaceOperationTimeoutError('SPACE operation timed out; inspect before retrying', {
      operationId: id,
      sandboxId: sbxId,
    });
  }

  async #verifyResourceState(id, action, operationId, desiredResources = null) {
    const expectedStates = EXPECTED_ACTION_STATES[action];
    if (!expectedStates) {
      throw new TargetPolicyError(`unsupported SPACE lifecycle action: ${String(action)}`);
    }
    let snapshot = null;
    let observedState = 'unknown';
    try {
      snapshot = await this.client.get(id);
      if (snapshot?.sandbox_id !== undefined && snapshot.sandbox_id !== id) {
        throw new SpaceAmbiguousResultError('SPACE sandbox identity mismatch during verification', {
          operationId,
          sandboxId: id,
        });
      }
      observedState = String(snapshot?.status || snapshot?.state || 'unknown').toLowerCase();
    } catch (error) {
      if (action === 'delete' && error instanceof SpaceApiError && error.statusCode === 404) {
        observedState = 'deleted';
      } else {
        throw error;
      }
    }
    if (!expectedStates.includes(observedState)) {
      throw new SpaceRecoveryRequiredError(
        `SPACE ${action} postcondition failed: expected ${expectedStates.join('|')} but observed ${observedState}`,
        {
          operationId,
          sandboxId: id,
          action,
          observedState,
          expectedStates,
        }
      );
    }
    let observedResources = null;
    if (snapshot?.resources && typeof snapshot.resources === 'object') {
      observedResources = {
        cpu: snapshot.resources.vcpu ?? snapshot.resources.cpu ?? null,
        memory:
          snapshot.resources.memory_mib != null
            ? snapshot.resources.memory_mib / 1024
            : (snapshot.resources.memory ?? null),
        disk:
          snapshot.resources.disk_mib != null
            ? snapshot.resources.disk_mib / 1024
            : (snapshot.resources.disk ?? null),
      };
      if (desiredResources) {
        const mismatch = Object.entries(desiredResources).some(
          ([k, expected]) => observedResources[k] != null && observedResources[k] !== expected
        );
        if (mismatch) {
          throw new SpaceRecoveryRequiredError('SPACE sandbox resources do not match requested profile', {
            operationId,
            sandboxId: id,
            action,
            observedState,
            expectedStates,
          });
        }
      }
    }
    return {
      state: observedState,
      resources: observedResources,
      metadata: snapshot?.metadata ?? null,
      verified: true,
    };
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
    const owner = resolveOwnerPrincipal(request);
    let createdAt = new Date(this.now());
    if (!Number.isFinite(createdAt.getTime())) throw new TargetPolicyError('SPACE clock is invalid');
    const expiresAt = new Date(createdAt.getTime() + request.ttl_minutes * 60_000).toISOString();
    const profile = sandboxProfile(request.profile);
    const labels = request.labels || {};
    if (
      Object.entries(labels).some(
        ([key, value]) =>
          !/^[a-zA-Z0-9_.-]{1,64}$/.test(key) || typeof value !== 'string' || value.length > 200
      )
    ) {
      throw new TargetPolicyError('SPACE labels must be bounded text metadata');
    }
    let body = {
      template: this.template,
      runtime: 'fc',
      name: request.name,
      metadata: {
        ...labels,
        commander_request_id: request.request_id,
        commander_profile: request.profile,
        commander_owner: owner,
        commander_managed: 'disposable-v1',
        commander_expires_at: expiresAt,
      },
    };
    if (profile.resources) {
      body.resources = {
        vcpu: profile.resources.cpu,
        memory_mib: profile.resources.memory * 1024,
        disk_mib: profile.resources.disk * 1024,
      };
    }
    const key = spaceIdempotencyKey({
      owner,
      operation: 'create',
      requestId: request.request_id,
      targetId: request.name,
      template: this.template,
      profile: request.profile,
    });
    // SPACE deduplicates creates only when method, path, body and key match.
    // Preserve the first expiry and body for in-process retries; never mutate
    // TTL under a reused idempotency key after a timeout.
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({
        owner, request_id: request.request_id, name: request.name,
        profile: request.profile, ttl_minutes: request.ttl_minutes,
        labels, template: this.template,
      })).digest('hex');
    const previous = this.#createIntents.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw new TargetPolicyError('SPACE create replay changed the original request');
      }
      createdAt = new Date(previous.createdAt);
      body = structuredClone(previous.body);
    } else {
      // Evict only intents whose sandbox has expired; never evict an active
      // sandbox's guard, so a reused request_id keeps one payload/body.
      if (this.#createIntents.size >= 1024) {
        const nowMs = this.now();
        for (const [intentKey, value] of [...this.#createIntents]) {
          if (Date.parse(value.expiresAt) <= nowMs) this.#createIntents.delete(intentKey);
          if (this.#createIntents.size < 1024) break;
        }
      }
      this.#createIntents.set(key, {
        fingerprint,
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt,
        body: structuredClone(body),
      });
    }
    const result = await this.client.create(body, key);
    if (!SANDBOX_ID.test(String(result?.sandbox_id || ''))) {
      throw new SpaceAmbiguousResultError('SPACE create response lacks a sandbox id', {
        operationId: result?.operation_id ?? null,
      });
    }
    await this.waitOperation(result.operation_id, {
      action: 'create',
      sandboxId: result.sandbox_id,
    });
    const desiredResources = profile.resources ? { ...profile.resources } : null;
    const verified = await this.#verifyResourceState(
      result.sandbox_id,
      'create',
      result.operation_id,
      desiredResources
    );
    const metadata = verified.metadata;
    const persistedExpiry = metadata?.commander_expires_at;
    const persistedExpiryMs = typeof persistedExpiry === 'string' ? Date.parse(persistedExpiry) : NaN;
    if (
      metadata?.commander_managed !== 'disposable-v1' ||
      metadata.commander_owner !== owner ||
      metadata.commander_request_id !== request.request_id ||
      !Number.isFinite(persistedExpiryMs) ||
      new Date(persistedExpiryMs).toISOString() !== persistedExpiry ||
      persistedExpiryMs <= new Date(this.now()).getTime()
    ) {
      throw new SpaceRecoveryRequiredError('SPACE create metadata does not match the verified request', {
        operationId: result.operation_id,
        sandboxId: result.sandbox_id,
        action: 'create',
      });
    }
    return {
      name: request.name,
      state: verified.state,
      capabilities: [...SPACE_LIFECYCLE_CAPABILITIES],
      lifecycle_capabilities: [...SPACE_LIFECYCLE_CAPABILITIES],
      execution_capabilities: [...SPACE_EXECUTION_CAPABILITIES],
      provider_ref: { id: result.sandbox_id },
      resources: verified.resources,
      desired_resources: desiredResources,
      evidence: {
        provider: 'space',
        request_id: request.request_id,
        owner_principal: owner,
        created_at: createdAt.toISOString(),
        expires_at: persistedExpiry,
        operation_id: result.operation_id,
        idempotency_key: key,
        template: this.template,
        runtime: 'fc',
        verified: verified.verified,
        lifecycle_ready: true,
        execution_ready: false,
        lifecycle_capabilities: [...SPACE_LIFECYCLE_CAPABILITIES],
        execution_capabilities: [...SPACE_EXECUTION_CAPABILITIES],
        ttl_enforced: false,
      },
    };
  }

  // Metadata lives on SPACE itself, not in gateway memory, so a fresh reconciler
  // can recover expiry work after a Commander restart. Scheduling stays opt-in.
  async reconcileExpired({ at = new Date(this.now()), maxPages = 10, maxDeletes = 25 } = {}) {
    const instant = at instanceof Date ? at.getTime() : NaN;
    if (!Number.isFinite(instant) ||
      !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 50 ||
      !Number.isInteger(maxDeletes) || maxDeletes < 1 || maxDeletes > 100 ||
      typeof this.client.list !== 'function') {
      throw new TargetPolicyError('SPACE expiry reconciliation requires list API, clock and budgets');
    }
    if (typeof this.#verifyOwnership !== 'function') {
      throw new SpaceRecoveryRequiredError('SPACE expiry reconciliation requires independent ownership proof');
    }
    const report = { scanned: 0, expired: 0, ownership_rejected: 0, deleted: 0, errors: [], complete: true };
    const cursors = new Set();
    let cursor = null;
    for (let page = 0; page < maxPages; page += 1) {
      const listing = await this.client.list({ cursor, limit: 100 });
      if (!listing || !Array.isArray(listing.data)) {
        throw new SpaceRecoveryRequiredError('SPACE list response cannot prove expiry ownership');
      }
      for (const entry of listing.data) {
        report.scanned += 1;
        const id = entry?.sandbox_id;
        const meta = entry?.metadata;
        if (!SANDBOX_ID.test(String(id || '')) ||
          !meta || meta.commander_managed !== 'disposable-v1' ||
          typeof meta.commander_owner !== 'string' ||
          typeof meta.commander_request_id !== 'string' ||
          !meta.commander_request_id.trim()) continue;
        const expiry = meta.commander_expires_at;
        const expiresMs = typeof expiry === 'string' ? Date.parse(expiry) : NaN;
        if (!Number.isFinite(expiresMs) || new Date(expiresMs).toISOString() !== expiry ||
            expiresMs > instant) continue;
        if (['deleted', 'destroyed', 'terminated'].includes(
          String(entry.status || entry.state || '').toLowerCase())) continue;
        const ownershipVerified = await this.#verifyOwnership(Object.freeze({
          sandbox_id: id,
          owner_principal: meta.commander_owner,
          request_id: meta.commander_request_id,
          expires_at: expiry,
        }));
        if (ownershipVerified !== true) {
          report.ownership_rejected += 1;
          continue;
        }
        report.expired += 1;
        if (report.deleted + report.errors.length >= maxDeletes) {
          report.complete = false;
          return report;
        }
        const requestId = 'expire-' + createHash('sha256')
          .update(id + '\0' + expiry).digest('hex');
        try {
          const result = await this.destroy({
            provider: 'space',
            provider_ref: { id },
            disposable: true,
            evidence: { owner_principal: meta.commander_owner, request_id: requestId },
          }, { owner_principal: meta.commander_owner, request_id: requestId });
          if (result?.verified !== true || result?.state !== 'deleted') {
            throw new SpaceRecoveryRequiredError('SPACE expiry delete not verified');
          }
          report.deleted += 1;
        } catch (error) {
          report.errors.push({ sandbox_id: id, code: error?.code || 'SPACE_DELETE_FAILED' });
        }
      }
      const next = listing.next_cursor;
      if (next == null) return report;
      if (typeof next !== 'string' || !next || next.length > 512 || cursors.has(next)) {
        throw new SpaceRecoveryRequiredError('SPACE expiry cursor did not advance');
      }
      cursors.add(next);
      cursor = next;
    }
    report.complete = false;
    return report;
  }

  async executeCommand(target, options = {}) {
    if (!this.commandExecutor) {
      throw new TargetPolicyError('SPACE command execution is disabled until operator admission');
    }
    return this.commandExecutor.execute(target, options);
  }

  async status(target) {
    const id = sandboxId(target);
    const result = await this.client.get(id);
    if (result?.sandbox_id !== undefined && result.sandbox_id !== id) {
      throw new SpaceAmbiguousResultError('SPACE status response sandbox_id mismatch', { sandboxId: id });
    }
    return { state: String(result?.status || result?.state || 'unknown').toLowerCase() };
  }

  async mutate(target, action, options = {}) {
    const id = sandboxId(target);
    const owner = resolveOwnerPrincipal(options?.owner_principal ? options : target);
    const requestId = resolveMutationRequestId(target, options);
    const key = spaceIdempotencyKey({
      owner,
      operation: action,
      requestId,
      targetId: id,
    });
    const result =
      action === 'delete'
        ? await this.client.delete(id, key)
        : await this.client.lifecycle(id, action, key);
    await this.waitOperation(result?.operation_id, { action, sandboxId: id });
    const postcondition = await this.#verifyResourceState(id, action, result.operation_id);
    return Object.freeze({
      operation_id: result.operation_id,
      action,
      state: postcondition.state,
      verified: postcondition.verified,
      idempotency_key: key,
    });
  }

  start(target, options) {
    return this.mutate(target, 'wake', options);
  }
  resume(target, options) {
    return this.mutate(target, 'wake', options);
  }
  pause(target, options) {
    return this.mutate(target, 'pause', options);
  }
  stop(target, options) {
    return this.mutate(target, 'suspend', options);
  }
  async destroy(target, options) {
    if (target?.disposable !== true) {
      throw new TargetPolicyError('SPACE destroy requires a disposable target');
    }
    return this.mutate(target, 'delete', options);
  }
  snapshot() {
    throw new TargetPolicyError('SPACE snapshots are not yet part of the reviewed provider contract');
  }
  fork() {
    throw new TargetPolicyError('SPACE fork is not yet part of the reviewed provider contract');
  }
}

/**
 * Build the SPACE provider.
 *
 * `commandsEnabled` is an explicit per-caller decision. `null` (the default)
 * follows COMMANDER_SPACE_COMMANDS; `false` builds a lifecycle-only provider
 * that can never execute a command, so maintenance paths such as expiry
 * reconciliation are not blocked by command admission. `true` still requires an
 * explicit policy authorizer: commands never run without one.
 */
export function createSpaceSandboxProvider({
  env = process.env,
  fetchImpl = globalThis.fetch,
  verifyOwnership,
  authorizeCommand = null,
  commandsEnabled = null,
} = {}) {
  if (commandsEnabled !== null && typeof commandsEnabled !== 'boolean') {
    throw new TypeError('SPACE commandsEnabled must be a boolean or null');
  }
  const config = validatedConfiguration(env);
  const client = new SpaceHttpClient({ apiUrl: config.apiUrl, token: config.token, fetchImpl });
  const commands = commandsEnabled === null
    ? env.COMMANDER_SPACE_COMMANDS === '1'
    : commandsEnabled;
  if (commands && typeof authorizeCommand !== 'function') {
    throw new SpaceConfigError('SPACE command admission requires an explicit policy authorizer');
  }
  const stream = commands
    ? new SpaceEventStream({
        dataPlaneUrl: env.SPACE_DATA_PLANE_URL,
        approvedHosts: String(env.COMMANDER_SPACE_APPROVED_DATA_HOSTS || '')
          .split(',').map((host) => host.trim()).filter(Boolean),
        fetchImpl,
      })
    : null;
  const commandExecutor = commands
    ? new SpaceCommandExecutor({ client, stream, authorize: authorizeCommand })
    : null;
  return new SpaceSandboxProvider({
    client,
    template: config.template,
    verifyOwnership,
    commandExecutor,
  });
}
