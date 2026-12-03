import path from 'node:path';
import { spawn } from 'node:child_process';
import { RepositoryPolicyError, requireRepositoryPolicy } from './repository-policy.js';

const MAX_LEASE_MS = 15 * 60 * 1000;
const SYSTEM_HELPER_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

function helperPath() {
  return `${path.dirname(process.execPath)}:${SYSTEM_HELPER_PATH}`;
}

export class WorkloadGrantError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WorkloadGrantError';
  }
}

export class WorkloadGrantBroker {
  async lease() {
    throw new WorkloadGrantError('WorkloadGrantBroker.lease not implemented');
  }
  async release() {
    throw new WorkloadGrantError('WorkloadGrantBroker.release not implemented');
  }
}

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new WorkloadGrantError(`${name} missing from workload grant`);
  }
  return value.trim();
}

export function validateGitGrant(lease, { now = Date.now() } = {}) {
  if (!lease || typeof lease !== 'object' || Array.isArray(lease)) {
    throw new WorkloadGrantError('grant broker returned an invalid lease');
  }
  const leaseId = requiredText(lease.lease_id, 'lease_id');
  const expiresAt = Date.parse(requiredText(lease.expires_at, 'expires_at'));
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt - now > MAX_LEASE_MS) {
    throw new WorkloadGrantError('workload grant must be live and expire within 15 minutes');
  }
  const git = lease.git;
  if (!git || typeof git !== 'object' || Array.isArray(git)) {
    throw new WorkloadGrantError('workload grant has no git credential');
  }
  const username = requiredText(git.username, 'git.username');
  const password = requiredText(git.password, 'git.password');
  return Object.freeze({
    lease_id: leaseId,
    expires_at: new Date(expiresAt).toISOString(),
    git: Object.freeze({ username, password }),
  });
}

export function requireGrantBroker(broker) {
  if (!broker || typeof broker.lease !== 'function' || typeof broker.release !== 'function') {
    throw new WorkloadGrantError(
      'private repository materialization requires a workload grant broker'
    );
  }
  return broker;
}

function authorizedRepository(policy, repoUrl) {
  try {
    const authorized = requireRepositoryPolicy(policy).authorize(repoUrl);
    if (typeof authorized?.identity !== 'string' || !authorized.identity.trim()) {
      throw new WorkloadGrantError('repository policy returned no identity');
    }
    return authorized.identity.trim();
  } catch (error) {
    if (error instanceof WorkloadGrantError) throw error;
    if (error instanceof RepositoryPolicyError) throw new WorkloadGrantError(error.message);
    throw error;
  }
}

function hasLeastPrivilegeGitPermissions(permissions) {
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return false;
  const entries = Object.entries(permissions);
  if (!entries.length || permissions.contents !== 'read') return false;
  const allowed = new Set(['contents', 'metadata']);
  return entries.every(([name, level]) => allowed.has(name) && level === 'read');
}

function runHelper(command, args, { input = null, env = {}, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...env,
        PATH: helperPath(),
      },
    });
    let stdout = '';
    let stderr = '';
    const limit = 64 * 1024;
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > limit) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > limit) child.kill('SIGKILL');
    });
    child.once('error', () => {
      clearTimeout(timer);
      reject(new WorkloadGrantError('workload grant helper could not start'));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new WorkloadGrantError(`workload grant helper failed (${signal || `exit-${code}`})`)
        );
        return;
      }
      resolve(stdout);
    });
    child.stdin.on('error', () => {});
    if (input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}

export class CommandWorkloadGrantBroker extends WorkloadGrantBroker {
  #leases = new Map();
  #orphans = new Set();

  constructor({ command, repositoryPolicy, env = {}, ttlSeconds = 600, timeoutMs = 10_000 } = {}) {
    super();
    if (typeof command !== 'string' || !path.isAbsolute(command)) {
      throw new WorkloadGrantError('workload grant helper command must be an absolute path');
    }
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 900) {
      throw new WorkloadGrantError('workload grant ttl must be between 60 and 900 seconds');
    }
    this.repositoryPolicy = requireRepositoryPolicy(repositoryPolicy);
    this.command = command;
    this.env = { ...env };
    this.ttlSeconds = ttlSeconds;
    this.timeoutMs = timeoutMs;
  }

  async lease(refs, context) {
    if (!Array.isArray(refs) || refs.length !== 1 || refs[0] !== 'grant://github/read-only') {
      throw new WorkloadGrantError('unsupported workload grant reference');
    }
    const repository = authorizedRepository(this.repositoryPolicy, context?.repository);
    let parsed;
    try {
      const raw = await runHelper(
        this.command,
        ['lease', '--repository', repository, '--ttl-seconds', String(this.ttlSeconds)],
        { env: this.env, timeoutMs: this.timeoutMs }
      );
      parsed = JSON.parse(raw);
    } catch (error) {
      if (error instanceof WorkloadGrantError) throw error;
      throw new WorkloadGrantError('workload grant helper returned invalid JSON');
    }
    let lease;
    try {
      lease = validateGitGrant(parsed);
    } catch (error) {
      // The helper has already issued the credential at this point. Never
      // leave a token live merely because its metadata failed validation. If
      // the helper cannot revoke it synchronously, track the token so a
      // subsequent sweep can finish the cleanup.
      if (typeof parsed?.git?.password === 'string' && parsed.git.password.trim()) {
        await this.#revokeOrphan(parsed.git.password);
      }
      throw error;
    }
    if (parsed.repository !== repository || !hasLeastPrivilegeGitPermissions(parsed.permissions)) {
      try {
        await this.#revokeOrphan(lease.git.password);
      } catch {
        throw new WorkloadGrantError('mis-scoped workload grant could not be revoked');
      }
      throw new WorkloadGrantError('workload grant helper returned a mis-scoped credential');
    }
    this.#leases.set(lease.lease_id, lease.git.password);
    return parsed;
  }

  // Revoke a token whose lease_id we never persisted. Used for tokens issued
  // for the wrong scope or that failed validation, where the helper has
  // already produced a credential before our checks could reject the request.
  async #revokeOrphan(token) {
    try {
      await this.#revokeToken(token);
    } catch (error) {
      this.#orphans.add(token);
      throw error;
    }
  }

  async #revokeToken(token) {
    try {
      await runHelper(this.command, ['release'], {
        input: JSON.stringify({ token }),
        env: this.env,
        timeoutMs: this.timeoutMs,
      });
    } catch {
      throw new WorkloadGrantError('workload grant could not be revoked');
    }
  }

  // Best-effort retry pass for tokens whose synchronous revoke failed. The
  // helper is the system of record for GitHub App tokens; we keep retrying
  // until every tracked orphan succeeds or a fresh revoke error is surfaced.
  // Returns the number of tokens that were still orphaned after the sweep.
  async sweepOrphans() {
    if (!this.#orphans.size) return 0;
    const remaining = new Set();
    for (const token of this.#orphans) {
      try {
        await this.#revokeToken(token);
      } catch {
        remaining.add(token);
      }
    }
    this.#orphans = remaining;
    return remaining.size;
  }

  async release(leaseId) {
    const token = this.#leases.get(leaseId);
    if (!token) throw new WorkloadGrantError('unknown workload grant lease');
    // Keep the lease addressable until revocation succeeds. A transient helper
    // failure must not destroy the only lease_id the caller can safely retry.
    // Orphan tracking is reserved for credentials that never acquired a valid
    // lease mapping (for example malformed or mis-scoped helper responses).
    await this.#revokeToken(token);
    this.#leases.delete(leaseId);
  }
}
