import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const SHA_RE = /^[0-9a-f]{40}$/;
const FINGERPRINT_RE = /^[0-9a-f]{64}$/;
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

function git(root, args, { allowFailure = false } = {}) {
  // Inspection must not run repository-configured hooks, emit host trace2
  // daemon callbacks, or refresh the index.
  const result = spawnSync(
    'git',
    [
      '--no-optional-locks',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'trace2.eventtarget=',
      '-c',
      'trace2.normaltarget=',
      '-c',
      'trace2.perftarget=',
      '-C',
      root,
      ...args,
    ],
    {
      encoding: args.includes('-z') ? null : 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: gitChildEnv(),
    }
  );
  if (result.error)
    throw new WorkspaceError('git executable unavailable', 'WORKSPACE_GIT_UNAVAILABLE');
  if (result.status !== 0) {
    if (allowFailure) return null;
    throw new WorkspaceError('workspace git inspection failed', 'WORKSPACE_GIT_FAILED');
  }
  return result.stdout;
}

function assertSafeGitInspection(root) {
  // Read names only: effective configuration may contain credentials. Reject
  // filters rather than bypassing normalization and returning a false state.
  // Git administrative metadata must remain trusted/stable during inspection.
  // Only repository-configured filters (local and worktree scope) count. System
  // and global filters such as git-lfs are host configuration, so they must not
  // trip the guard. --show-scope tags each key so we can keep the repository ones.
  const configEntries = String(
    git(root, ['config', '--null', '--show-scope', '--name-only', '--list'])
  ).split('\0');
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
  // Status otherwise descends into submodules whose configuration is separate.
  // Reject them explicitly; ignoring them would lose dirty-state semantics.
  const index = git(root, ['ls-files', '--stage', '-z']);
  if (
    index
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

function realExistingDirectory(root) {
  if (typeof root !== 'string' || !root.trim())
    throw new WorkspaceError('workspace root is required', 'WORKSPACE_INVALID');
  let resolved;
  try {
    resolved = fs.realpathSync(path.resolve(root));
  } catch {
    throw new WorkspaceError('workspace root does not exist', 'WORKSPACE_NOT_FOUND');
  }
  if (!fs.statSync(resolved).isDirectory())
    throw new WorkspaceError('workspace root must be a directory', 'WORKSPACE_INVALID');
  return resolved;
}

export function inspectWorkspace(root) {
  const requestedRoot = realExistingDirectory(root);
  const topLevelRaw = git(requestedRoot, ['rev-parse', '--show-toplevel']);
  const topLevel = fs.realpathSync(String(topLevelRaw).trim());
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
  assertSafeGitInspection(topLevel);
  const headRaw = git(topLevel, ['rev-parse', '--verify', 'HEAD'], { allowFailure: true });
  const head_sha = headRaw == null ? null : String(headRaw).trim();
  if (head_sha != null && !SHA_RE.test(head_sha))
    throw new WorkspaceError('git HEAD is invalid', 'WORKSPACE_GIT_FAILED');
  const status = git(topLevel, [
    'status',
    '--porcelain=v2',
    '-z',
    '--untracked-files=all',
    '--ignore-submodules=none',
  ]);
  const statusBuffer = Buffer.isBuffer(status) ? status : Buffer.from(status || '');
  const status_sha256 = sha256(statusBuffer);
  const identityDigest = sha256(topLevel);
  const workspace_id = `ws_${identityDigest.slice(0, 32)}`;
  const fingerprint = sha256(JSON.stringify({ workspace_id, head_sha, status_sha256 }));
  return {
    workspace_id,
    root: topLevel,
    head_sha,
    dirty: statusBuffer.length > 0,
    fingerprint,
  };
}

export function assertWorkspaceFingerprint(root, expectedFingerprint) {
  if (typeof expectedFingerprint !== 'string' || !FINGERPRINT_RE.test(expectedFingerprint)) {
    throw new WorkspaceError(
      'expected_fingerprint must be 64 lowercase hex chars',
      'WORKSPACE_INVALID'
    );
  }
  const observed = inspectWorkspace(root);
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

  identify(root) {
    return inspectWorkspace(root);
  }

  claim({ root, owner_id, ttl_ms } = {}) {
    const workspace = inspectWorkspace(root);
    const lease = this.leases.acquire({
      resource_id: `workspace:${workspace.workspace_id}`,
      owner_id,
      ...(ttl_ms == null ? {} : { ttl_ms }),
    });
    return { workspace, lease };
  }

  renew({ root, lease_id, owner_id, ttl_ms } = {}) {
    const workspace = inspectWorkspace(root);
    const lease = this.leases.renew({
      resource_id: `workspace:${workspace.workspace_id}`,
      lease_id,
      owner_id,
      ...(ttl_ms == null ? {} : { ttl_ms }),
    });
    return { workspace, lease };
  }

  assertMutation({ root, lease_id, owner_id, expected_fingerprint } = {}) {
    const workspace = assertWorkspaceFingerprint(root, expected_fingerprint);
    const lease = this.leases.assertOwned({
      resource_id: `workspace:${workspace.workspace_id}`,
      lease_id,
      owner_id,
    });
    return { workspace, lease };
  }

  release({ root, lease_id, owner_id } = {}) {
    const workspace = inspectWorkspace(root);
    const lease = this.leases.release({
      resource_id: `workspace:${workspace.workspace_id}`,
      lease_id,
      owner_id,
    });
    return { workspace, lease };
  }
}
