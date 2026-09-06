export class RepositoryPolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RepositoryPolicyError';
  }
}

export class RepositoryPolicy {
  authorize() {
    throw new RepositoryPolicyError('RepositoryPolicy.authorize not implemented');
  }
}

function normalizedSet(values, name, normalize = (value) => value) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new RepositoryPolicyError(`${name} must contain at least one value`);
  }
  const out = new Set();
  for (const value of values) {
    const text = String(value ?? '').trim();
    if (!text) throw new RepositoryPolicyError(`${name} contains an empty value`);
    out.add(normalize(text));
  }
  return out;
}

export class GitHubRepositoryPolicy extends RepositoryPolicy {
  constructor({ allowedHosts = ['github.com'], allowedOwners } = {}) {
    super();
    this.allowedHosts = normalizedSet(allowedHosts, 'allowedHosts', (value) => value.toLowerCase());
    this.allowedOwners = normalizedSet(allowedOwners, 'allowedOwners');
  }

  authorize(repoUrl) {
    let parsed;
    try {
      parsed = new URL(String(repoUrl ?? '').trim());
    } catch {
      throw new RepositoryPolicyError('repository URL must be a valid HTTPS URL');
    }
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new RepositoryPolicyError('repository URL must be credential-free HTTPS');
    }
    if (!this.allowedHosts.has(host)) {
      throw new RepositoryPolicyError('repository host is not allowed');
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length !== 2) {
      throw new RepositoryPolicyError('repository URL must identify exactly one owner/repository');
    }
    const owner = segments[0];
    const repository = segments[1].replace(/\.git$/, '');
    if (!/^[A-Za-z0-9._-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repository)) {
      throw new RepositoryPolicyError('repository owner/name contains unsupported characters');
    }
    if (!this.allowedOwners.has(owner)) {
      throw new RepositoryPolicyError('repository owner is not allowed');
    }
    const identity = `${owner}/${repository}`;
    return Object.freeze({
      host,
      owner,
      repository,
      identity,
      url: `https://${host}/${identity}.git`,
    });
  }
}

export function requireRepositoryPolicy(policy) {
  if (!policy || typeof policy.authorize !== 'function') {
    throw new RepositoryPolicyError('repository materialization requires an explicit repository policy');
  }
  return policy;
}
