import { createHash } from 'node:crypto';

const COMMANDERD_REF = /^commanderd:([0-9a-f]{40}):sha256:([0-9a-f]{64})$/;
const MAX_COMMANDERD_ARTIFACT_BYTES = 128 * 1024 * 1024;

export class ArtifactResolutionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArtifactResolutionError';
  }
}

export function parseCommanderdArtifactRef(value) {
  if (typeof value !== 'string') {
    throw new ArtifactResolutionError('commanderd artifact_ref must be a string');
  }
  const artifactRef = value.trim();
  const match = COMMANDERD_REF.exec(artifactRef);
  if (!match) {
    throw new ArtifactResolutionError('commanderd artifact_ref must pin source SHA and sha256 digest');
  }
  return Object.freeze({
    artifact_ref: artifactRef,
    source_sha: match[1],
    sha256: match[2],
  });
}
export function requireArtifactResolver(resolver) {
  if (!resolver || typeof resolver.resolve !== 'function') {
    throw new ArtifactResolutionError('commanderd bootstrap requires an artifact resolver');
  }
  return resolver;
}

export async function resolveCommanderdArtifact(resolver, bootstrap, context = {}) {
  const service = requireArtifactResolver(resolver);
  const resolved = await service.resolve(bootstrap.artifact_ref, context);
  if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) {
    throw new ArtifactResolutionError('artifact resolver returned invalid metadata');
  }
  if (!Buffer.isBuffer(resolved.bytes)) {
    throw new ArtifactResolutionError('artifact resolver must return commanderd bytes in memory');
  }
  if (resolved.bytes.length < 1 || resolved.bytes.length > MAX_COMMANDERD_ARTIFACT_BYTES) {
    throw new ArtifactResolutionError('commanderd artifact size is outside the allowed bound');
  }
  if (resolved.source_sha !== bootstrap.source_sha || resolved.sha256 !== bootstrap.sha256) {
    throw new ArtifactResolutionError('artifact resolver metadata does not match requested pin');
  }
  const version = String(resolved.version || '').trim();
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new ArtifactResolutionError('commanderd artifact must have an immutable semver release version');
  }
  if (resolved.provenance_verified !== true) {
    throw new ArtifactResolutionError('commanderd artifact provenance must be verified before bootstrap');
  }
  const computed = createHash('sha256').update(resolved.bytes).digest('hex');
  if (computed !== bootstrap.sha256) {
    throw new ArtifactResolutionError('commanderd artifact digest mismatch before upload');
  }
  return Object.freeze({
    bytes: Buffer.from(resolved.bytes),
    source_sha: bootstrap.source_sha,
    sha256: bootstrap.sha256,
    version,
    provenance_verified: true,
    size: resolved.bytes.length,
  });
}

export function sha256Buffer(value) {
  return createHash('sha256').update(value).digest('hex');
}
