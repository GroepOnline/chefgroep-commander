import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const SHA_RE = /^[0-9a-f]{40}$/;
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const MAX_GIT_BUFFER = 8 * 1024 * 1024;
const GIT_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
];

export class WorkspaceError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.details = details;
  }
}

export class WorkspaceChangedError extends WorkspaceError {
  constructor(expected, actual) {
    super('workspace git state changed since the expected fingerprint', 'WORKSPACE_CHANGED', {
      expected_fingerprint: expected,
      actual_fingerprint: actual,
    });
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/**
 * Minimal child environment for git subprocesses. Never pass service
 * credentials or ambient GIT_* repository/config routing to the child.
 */
export function gitChildEnv() {
  return Object.fromEntries(
    GIT_ENV_KEYS.filter((key) => process.env[key] !== undefined).map((key) => [
      key,
      process.env[key],
    ])
  );
}

export function runGit(
  root,
  args,
  { encoding = args.includes('-z') ? null : 'utf8', maxBuffer = MAX_GIT_BUFFER } = {}
) {
  return new Promise((resolve) => {
    // Inspection must not run repository-configured hooks or refresh the index.
    const child = spawn(
      'git',
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', root, ...args],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: gitChildEnv(),
      }
    );
    const stdoutChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let bufferError = null;
    let settled = false;

    const emptyStdout = () => (encoding ? '' : Buffer.alloc(0));
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const failBuffer = () => {
      if (bufferError) return;
      bufferError = Object.assign(new Error('git output exceeded maxBuffer'), { code: 'ENOBUFS' });
      child.stdout.destroy();
      child.stderr.destroy();
      child.kill('SIGKILL');
    };

    child.stdout.on('data', (chunk) => {
      if (bufferError) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) {
        failBuffer();
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (bufferError) return;
      stderrBytes += chunk.length;
      if (stderrBytes > maxBuffer) {
        failBuffer();
      }
    });
    child.on('error', (error) => {
      finish({ error, status: null, signal: null, stdout: emptyStdout() });
    });
    child.on('close', (status, signal) => {
      if (bufferError) {
        finish({ error: bufferError, status: null, signal, stdout: emptyStdout() });
        return;
      }
      const buffer = Buffer.concat(stdoutChunks, stdoutBytes);
      finish({
        error: null,
        status,
        signal,
        stdout: encoding ? buffer.toString(encoding) : buffer,
      });
    });
  });
}

function unwrapGitResult(result, { allowFailure = false } = {}) {
  if (result.error)
    throw new WorkspaceError('git executable unavailable', 'WORKSPACE_GIT_UNAVAILABLE');
  if (result.status !== 0) {
    if (allowFailure) return null;
    throw new WorkspaceError('workspace git inspection failed', 'WORKSPACE_GIT_FAILED');
  }
  return result.stdout;
}

async function git(root, args, { allowFailure = false } = {}) {
  return unwrapGitResult(await runGit(root, args), { allowFailure });
}

function assertSafeGitConfig(configOutput) {
  // Read names only: effective configuration may contain credentials. Reject
  // filters rather than bypassing normalization and returning a false state.
  // Git administrative metadata must remain trusted/stable during inspection.
  // Only repository-configured filters (local and worktree scope) count. System
  // and global filters such as git-lfs are host configuration, so they must not
  // trip the guard. --show-scope tags each key so we can keep the repository ones.
  const configEntries = String(configOutput).split('\0');
  for (let i = 0; i + 1 < configEntries.length; i += 2) {
    const scope = configEntries[i];
    const key = configEntries[i + 1];
    if ((scope === 'local' || scope === 'worktree') && /^filter\..*\.(clean|process)$/s.test(key)) {
      throw new WorkspaceError(
        'workspace inspection does not support executable git filters',
        'WORKSPACE_UNSAFE_GIT_CONFIG'
      );
    }
  }
}

function assertNoSubmodules(indexOutput) {
  // Status otherwise descends into submodules whose configuration is separate.
  // Reject them explicitly; ignoring them would lose dirty-state semantics.
  if (
    indexOutput
      .toString('utf8')
      .split('\0')
      .some((entry) => entry.startsWith('160000 '))
  ) {
    throw new WorkspaceError(
      'workspace inspection does not support submodules',
      'WORKSPACE_UNSUPPORTED_SUBMODULES'
    );
  }
}

function buildWorkspaceState({ root, workspace_id, head_sha, status }) {
  const statusBuffer = Buffer.isBuffer(status) ? status : Buffer.from(status || '');
  const statusSha256 = sha256(statusBuffer);
  const fingerprint = sha256(JSON.stringify({ workspace_id, head_sha, status_sha256: statusSha256 }));
  return {
    workspace_id,
    root,
    head_sha,
    dirty: statusBuffer.length > 0,
    fingerprint,
  };
}

async function readWorkspaceStatus(root) {
  return git(root, [
    'status',
    '--porcelain=v2',
    '-z',
    '--untracked-files=all',
    '--ignore-submodules=none',
  ]);
}

async function realExistingDirectory(root) {
  if (typeof root !== 'string' || !root.trim())
    throw new WorkspaceError('workspace root is required', 'WORKSPACE_INVALID');
  let resolved;
  try {
    resolved = await fsp.realpath(path.resolve(root));
  } catch {
    throw new WorkspaceError('workspace root does not exist', 'WORKSPACE_NOT_FOUND');
  }
  if (!(await fsp.stat(resolved)).isDirectory())
    throw new WorkspaceError('workspace root must be a directory', 'WORKSPACE_INVALID');
  return resolved;
}

export async function inspectWorkspace(root) {
  const requestedRoot = await realExistingDirectory(root);
  const topLevelRaw = await git(requestedRoot, ['rev-parse', '--show-toplevel']);
  const topLevel = await fsp.realpath(String(topLevelRaw).trim());
  if (topLevel !== requestedRoot) {
    throw new WorkspaceError(
      'workspace root must be the git top-level directory',
      'WORKSPACE_ROOT_MISMATCH',
      {
        workspace_root: requestedRoot,
        git_top_level: topLevel,
      }
    );
  }
  // Run independent pre-status safety and HEAD checks concurrently. runGit
  // always resolves without rejecting, so all child processes settle before any
  // error is thrown and precedence stays deterministic.
  const [configResult, indexResult, headResult] = await Promise.all([
    runGit(topLevel, ['config', '--null', '--show-scope', '--name-only', '--list']),
    runGit(topLevel, ['ls-files', '--stage', '-z']),
    runGit(topLevel, ['rev-parse', '--verify', 'HEAD']),
  ]);
  assertSafeGitConfig(unwrapGitResult(configResult));
  assertNoSubmodules(unwrapGitResult(indexResult));
  const headRaw = unwrapGitResult(headResult, { allowFailure: true });
  const head_sha = headRaw == null ? null : String(headRaw).trim();
  if (head_sha != null && !SHA_RE.test(head_sha))
    throw new WorkspaceError('git HEAD is invalid', 'WORKSPACE_GIT_FAILED');
  const status = await readWorkspaceStatus(topLevel);
  const identityDigest = sha256(topLevel);
  const workspace_id = `ws_${identityDigest.slice(0, 32)}`;
  return buildWorkspaceState({
    root: topLevel,
    workspace_id,
    head_sha,
    status,
  });
}

export async function refreshWorkspaceStatus(workspace) {
  if (
    !workspace ||
    typeof workspace !== 'object' ||
    typeof workspace.root !== 'string' ||
    !workspace.root.trim() ||
    typeof workspace.workspace_id !== 'string' ||
    !workspace.workspace_id ||
    (workspace.head_sha !== null &&
      (typeof workspace.head_sha !== 'string' || !SHA_RE.test(workspace.head_sha)))
  ) {
    throw new WorkspaceError('verified workspace metadata is required', 'WORKSPACE_INVALID');
  }
  const status = await readWorkspaceStatus(workspace.root);
  return buildWorkspaceState({
    root: workspace.root,
    workspace_id: workspace.workspace_id,
    head_sha: workspace.head_sha,
    status,
  });
}

export async function assertWorkspaceFingerprint(root, expectedFingerprint) {
  if (typeof expectedFingerprint !== 'string' || !FINGERPRINT_RE.test(expectedFingerprint)) {
    throw new WorkspaceError(
      'expected_fingerprint must be 64 lowercase hex chars',
      'WORKSPACE_INVALID'
    );
  }
  const observed = await inspectWorkspace(root);
  if (observed.fingerprint !== expectedFingerprint) {
    throw new WorkspaceChangedError(expectedFingerprint, observed.fingerprint);
  }
  return observed;
}

export class WorkspaceGuard {
  constructor({ leases } = {}) {
    if (!leases)
      throw new WorkspaceError('WorkspaceGuard requires a lease registry', 'WORKSPACE_INVALID');
    this.leases = leases;
  }

  async identify(root) {
    return inspectWorkspace(root);
  }

  async refreshStatus(workspace) {
    return refreshWorkspaceStatus(workspace);
  }

  async claim({ root, owner_id, ttl_ms } = {}) {
    const workspace = await inspectWorkspace(root);
    const lease = this.leases.acquire({
      resource_id: `workspace:${workspace.workspace_id}`,
      owner_id,
      ...(ttl_ms == null ? {} : { ttl_ms }),
    });
    return { workspace, lease };
  }

  async renew({ root, lease_id, owner_id, ttl_ms } = {}) {
    const workspace = await inspectWorkspace(root);
    const lease = this.leases.renew({
      resource_id: `workspace:${workspace.workspace_id}`,
      lease_id,
      owner_id,
      ...(ttl_ms == null ? {} : { ttl_ms }),
    });
    return { workspace, lease };
  }

  async assertMutation({ root, lease_id, owner_id, expected_fingerprint } = {}) {
    const workspace = await assertWorkspaceFingerprint(root, expected_fingerprint);
    const lease = this.leases.assertOwned({
      resource_id: `workspace:${workspace.workspace_id}`,
      lease_id,
      owner_id,
    });
    return { workspace, lease };
  }

  async release({ root, lease_id, owner_id } = {}) {
    const workspace = await inspectWorkspace(root);
    const lease = this.leases.release({
      resource_id: `workspace:${workspace.workspace_id}`,
      lease_id,
      owner_id,
    });
    return { workspace, lease };
  }
}
