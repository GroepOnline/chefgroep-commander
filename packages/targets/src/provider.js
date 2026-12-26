import { parseCommanderdArtifactRef } from './artifacts.js';
import { RepositoryPolicyError, requireRepositoryPolicy } from './repository-policy.js';

const RAW_SECRET_KEY = /(?:api.?key|password|credential|secret|token)/i;
const SECRET_REFERENCE_KEY = /(?:_ref|Refs?|references)$/i;
const RAW_DAYTONA_KEY = /^dtn_[A-Za-z0-9]+$/;

export class TargetPolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TargetPolicyError';
  }
}

export class UnsupportedTargetProviderError extends Error {
  constructor(provider) {
    super(`unsupported target provider: ${String(provider)}`);
    this.name = 'UnsupportedTargetProviderError';
  }
}

export class TargetProvisionError extends Error {
  constructor({ provider, stage, cleanup }) {
    super(`target provisioning failed: provider=${provider} stage=${stage} cleanup=${cleanup}`);
    this.name = 'TargetProvisionError';
    this.provider = provider;
    this.stage = stage;
    this.cleanup = cleanup;
  }
}

function requiredText(value, name) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

function resolveWorkspaceRepository(workspace, repositoryPolicy) {
  if (!Object.hasOwn(workspace, 'repo_url') || workspace.repo_url == null) {
    return { url: null, identity: null };
  }
  const rawRepoUrl = requiredText(workspace.repo_url, 'workspace.repo_url');
  try {
    const policy = requireRepositoryPolicy(repositoryPolicy);
    const authorized = policy.authorize(rawRepoUrl);
    return {
      url: requiredText(authorized?.url, 'repository policy url'),
      identity: requiredText(authorized?.identity, 'repository policy identity'),
    };
  } catch (error) {
    if (error instanceof RepositoryPolicyError) throw new TargetPolicyError(error.message);
    throw error;
  }
}

function normalizeWorkspace(value, { repositoryPolicy = null } = {}) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('workspace must be an object');
  }
  const workspacePath = requiredText(value.path, 'workspace.path');
  if (workspacePath.startsWith('/') || workspacePath.split('/').includes('..')) {
    throw new TargetPolicyError('workspace.path must stay relative to the sandbox workspace root');
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(workspacePath)) {
    throw new TargetPolicyError('workspace.path contains unsupported characters');
  }
  const mode = value.mode == null ? '755' : String(value.mode);
  if (!['700', '750', '755'].includes(mode)) {
    throw new TargetPolicyError('workspace.mode must be 700, 750, or 755');
  }
  const resolvedRepo = resolveWorkspaceRepository(value, repositoryPolicy);
  const repoUrl = resolvedRepo.url;
  const repositoryIdentity = resolvedRepo.identity;
  const branch = value.branch == null ? null : requiredText(value.branch, 'workspace.branch');
  if (branch && !/^[A-Za-z0-9._/-]+$/.test(branch)) {
    throw new TargetPolicyError('workspace.branch contains unsupported characters');
  }
  const depth = value.depth == null ? 1 : Number(value.depth);
  if (!Number.isInteger(depth) || depth < 1 || depth > 100) {
    throw new TargetPolicyError('workspace.depth must be an integer between 1 and 100');
  }
  return Object.freeze({ path: workspacePath, mode, repo_url: repoUrl, repository_identity: repositoryIdentity, branch, depth });
}

function normalizeBootstrap(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('bootstrap must be an object');
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'artifact_ref') {
    throw new TargetPolicyError('bootstrap accepts only artifact_ref');
  }
  const parsed = parseCommanderdArtifactRef(value.artifact_ref);
  return Object.freeze({ kind: 'commanderd', ...parsed });
}

function rejectRawSecrets(value, path = 'request') {
  if (typeof value === 'string' && RAW_DAYTONA_KEY.test(value)) {
    throw new TargetPolicyError(`${path} contains raw provider credentials`);
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (RAW_SECRET_KEY.test(key) && !SECRET_REFERENCE_KEY.test(key)) {
      throw new TargetPolicyError(`${childPath} must be a reference, not raw secret material`);
    }
    rejectRawSecrets(child, childPath);
  }
}

export function normalizePrepareRequest(request, { repositoryPolicy = null } = {}) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new TypeError('target.prepare request must be an object');
  }
  rejectRawSecrets(request);
  const provider = requiredText(request.provider, 'provider');
  const profile = requiredText(request.profile, 'profile');
  const requestId = requiredText(request.request_id, 'request_id');
  const name = requiredText(request.name, 'name');
  const ttlMinutes = request.ttl_minutes ?? 60;
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > 1440) {
    throw new TypeError('ttl_minutes must be an integer between 1 and 1440');
  }
  const secretRefs = request.secret_refs ?? [];
  if (!Array.isArray(secretRefs) || secretRefs.some((ref) => typeof ref !== 'string' || !ref.trim())) {
    throw new TypeError('secret_refs must contain non-empty reference strings');
  }
  const labels = request.labels ?? {};
  if (!labels || typeof labels !== 'object' || Array.isArray(labels)) {
    throw new TypeError('labels must be an object');
  }
  const ownerPrincipal =
    request.owner_principal == null
      ? request.principal_id == null
        ? null
        : requiredText(request.principal_id, 'principal_id')
      : requiredText(request.owner_principal, 'owner_principal');
  return Object.freeze({
    request_id: requestId,
    ...(ownerPrincipal ? { owner_principal: ownerPrincipal } : {}),
    lifecycle: 'ephemeral',
    provider,
    profile,
    name,
    ttl_minutes: ttlMinutes,
    disposable: request.disposable === true,
    labels: { ...labels },
    workspace: normalizeWorkspace(request.workspace, { repositoryPolicy }),
    bootstrap: normalizeBootstrap(request.bootstrap),
    secret_refs: secretRefs.map((ref) => ref.trim()),
  });
}

export class SandboxProvider {
  constructor(id) {
    this.id = requiredText(id, 'provider id');
  }
  async prepare() { throw new Error('SandboxProvider.prepare not implemented'); }
  async status() { throw new Error('SandboxProvider.status not implemented'); }
  async start() { throw new Error('SandboxProvider.start not implemented'); }
  async stop() { throw new Error('SandboxProvider.stop not implemented'); }
  async pause() { throw new Error('SandboxProvider.pause not implemented'); }
  async resume() { throw new Error('SandboxProvider.resume not implemented'); }
  async destroy() { throw new Error('SandboxProvider.destroy not implemented'); }
  async snapshot() { throw new Error('SandboxProvider.snapshot not implemented'); }
  async fork() { throw new Error('SandboxProvider.fork not implemented'); }
}
