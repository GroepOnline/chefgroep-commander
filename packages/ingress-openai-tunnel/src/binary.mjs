import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { IngressConfigError } from '../../ingress/src/errors.mjs';
import { hostPlatformArch, selectArtifact } from './lock.mjs';

export function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

export function verifyChecksum(file, expected) {
  if (!expected || !/^[0-9a-f]{64}$/.test(expected)) {
    throw new IngressConfigError('binary checksum is required', 'CHECKSUM_REQUIRED');
  }
  if (!fs.existsSync(file)) {
    throw new IngressConfigError('tunnel-client binary is missing', 'BINARY_MISSING');
  }
  const actual = sha256File(file);
  if (actual !== expected) {
    throw new IngressConfigError('tunnel-client checksum mismatch', 'CHECKSUM_MISMATCH');
  }
  return actual;
}

export function readVersion(binaryPath, spawnImpl = spawnSync) {
  const result = spawnImpl(binaryPath, ['--version'], {
    encoding: 'utf8',
    timeout: 4000,
    env: { PATH: process.env.PATH || '' },
  });
  if (result.error) {
    throw new IngressConfigError('tunnel-client binary could not be executed', 'BINARY_EXEC');
  }
  const text = `${result.stdout || ''}${result.stderr || ''}`.trim();
  const match = text.match(/(\d+\.\d+\.\d+)/);
  if (!match) {
    throw new IngressConfigError('tunnel-client version output is unreadable', 'VERSION_UNREADABLE');
  }
  return match[1];
}

export function verifyPinnedBinary({
  binaryPath,
  lock,
  binarySha256,
  platform = process.platform,
  arch = process.arch,
  flavor,
  spawnImpl = spawnSync,
}) {
  if (!binaryPath) {
    throw new IngressConfigError('tunnel-client binary_path is required', 'BINARY_MISSING');
  }
  const resolved = path.resolve(binaryPath);
  if (!fs.existsSync(resolved)) {
    throw new IngressConfigError('tunnel-client binary is missing', 'BINARY_MISSING');
  }
  const st = fs.statSync(resolved);
  if (!st.isFile()) {
    throw new IngressConfigError('tunnel-client binary_path is not a file', 'BINARY_INVALID');
  }
  const artifact = selectArtifact(lock, {
    platform,
    arch,
    flavor: flavor || lock.preferred_flavor || lock.fleet?.chosen_flavor,
  });
  verifyChecksum(resolved, binarySha256);
  const version = readVersion(resolved, spawnImpl);
  const expected = String(lock.version || lock.release?.version || '').replace(/^v/, '');
  if (version !== expected) {
    throw new IngressConfigError(
      `tunnel-client version mismatch: got ${version} want ${expected}`,
      'VERSION_MISMATCH',
    );
  }
  return {
    path: resolved,
    sha256: binarySha256,
    version,
    artifact,
    host: hostPlatformArch(platform, arch),
  };
}

export function binarySupportsRuntimes(binaryPath, spawnImpl = spawnSync) {
  const result = spawnImpl(binaryPath, ['runtimes', '--help'], {
    encoding: 'utf8',
    timeout: 4000,
    env: { PATH: process.env.PATH || '' },
  });
  if (result.error || result.status !== 0) return false;
  const text = `${result.stdout || ''}${result.stderr || ''}`;
  return /\bruntimes\b/.test(text) || /\bconnect\b/.test(text);
}
