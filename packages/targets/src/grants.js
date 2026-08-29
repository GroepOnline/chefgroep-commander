import path from 'node:path';
import { spawn } from 'node:child_process';

const MAX_LEASE_MS = 15 * 60 * 1000;

export class WorkloadGrantError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WorkloadGrantError';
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
    throw new WorkloadGrantError('private repository materialization requires a workload grant broker');
  }
  return broker;
}


function repoIdentity(repoUrl) {
  const normalized = String(repoUrl || '').replace(/\.git$/, '');
  const match = /^https:\/\/github\.com\/(GroepOnline\/[A-Za-z0-9._-]+)$/.exec(normalized);
  if (!match) throw new WorkloadGrantError('grant repository must be a GroepOnline GitHub HTTPS URL');
  return match[1];
}

function runHelper(command, args, { input = null, env = {}, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
        ...env,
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
        reject(new WorkloadGrantError(`workload grant helper failed (${signal || `exit-${code}`})`));
        return;
      }
      resolve(stdout);
    });
    child.stdin.on('error', () => {});
    if (input !== null) child.stdin.end(input);
    else child.stdin.end();
  });
}

export class CommandWorkloadGrantBroker {
  #leases = new Map();

  constructor({ command, env = {}, ttlSeconds = 600, timeoutMs = 10_000 } = {}) {
    if (typeof command !== 'string' || !path.isAbsolute(command)) {
      throw new WorkloadGrantError('workload grant helper command must be an absolute path');
    }
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 900) {
      throw new WorkloadGrantError('workload grant ttl must be between 60 and 900 seconds');
    }
    this.command = command;
    this.env = { ...env };
    this.ttlSeconds = ttlSeconds;
    this.timeoutMs = timeoutMs;
  }

  async lease(refs, context) {
    if (!Array.isArray(refs) || refs.length !== 1 || refs[0] !== 'grant://github/read-only') {
      throw new WorkloadGrantError('unsupported workload grant reference');
    }
    const repository = repoIdentity(context?.repository);
    let parsed;
    try {
      const raw = await runHelper(this.command, [
        'lease', '--repository', repository, '--ttl-seconds', String(this.ttlSeconds),
      ], { env: this.env, timeoutMs: this.timeoutMs });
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
      // leave a token live merely because its metadata failed validation.
      if (typeof parsed?.git?.password === 'string' && parsed.git.password.trim()) {
        await this.#revokeToken(parsed.git.password);
      }
      throw error;
    }
    if (parsed.repository !== repository || parsed.permissions?.contents !== 'read') {
      try {
        await this.#revokeToken(lease.git.password);
      } catch {
        throw new WorkloadGrantError('mis-scoped workload grant could not be revoked');
      }
      throw new WorkloadGrantError('workload grant helper returned a mis-scoped credential');
    }
    this.#leases.set(lease.lease_id, lease.git.password);
    return parsed;
  }

  async #revokeToken(token) {
    try {
      await runHelper(this.command, ['release'], {
        input: JSON.stringify({ token }), env: this.env, timeoutMs: this.timeoutMs,
      });
    } catch {
      throw new WorkloadGrantError('workload grant could not be revoked');
    }
  }

  async release(leaseId) {
    const token = this.#leases.get(leaseId);
    if (!token) throw new WorkloadGrantError('unknown workload grant lease');
    await this.#revokeToken(token);
    this.#leases.delete(leaseId);
  }
}
