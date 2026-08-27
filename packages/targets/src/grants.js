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
