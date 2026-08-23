import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AllowlistError, SnapshotPathError } from './errors.js';

export const BANNED_HOME_STATE_DIRS = Object.freeze([
  '.claude-server-commander',
  '.desktop-commander-device',
  '.claude-server-commander',
]);

export function expandHome(filepath, home = os.homedir()) {
  if (filepath === '~' || filepath.startsWith('~/') || filepath.startsWith(`~${path.sep}`)) {
    return path.join(home, filepath.slice(1));
  }
  return filepath;
}

export function resolvePath(filepath, { cwd = process.cwd(), home = os.homedir() } = {}) {
  const expanded = expandHome(filepath, home);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(cwd, expanded);
}

function normalizeDir(p) {
  const n = path.resolve(p);
  return n.endsWith(path.sep) ? n.slice(0, -1) : n;
}

/**
 * Fail-closed: empty allowedDirectories denies every path.
 * A single "/" allows all (explicit world-open).
 */
export function isPathAllowed(targetPath, allowedDirectories) {
  const dirs = Array.isArray(allowedDirectories) ? allowedDirectories : [];
  if (dirs.length === 0) return false;
  if (dirs.includes('/')) return true;
  const normalizedTarget = normalizeDir(targetPath);
  return dirs.some((dir) => {
    const allowed = normalizeDir(expandHome(dir));
    return normalizedTarget === allowed || normalizedTarget.startsWith(allowed + path.sep);
  });
}

export function assertAllowed(targetPath, allowedDirectories) {
  const dirs = Array.isArray(allowedDirectories) ? allowedDirectories : [];
  if (dirs.length === 0) {
    throw new AllowlistError(
      'Access denied: allowedDirectories is empty. Commander requires explicit directory allowlisting (fail-closed).',
    );
  }
  if (!isPathAllowed(targetPath, dirs)) {
    throw new AllowlistError(`Access denied: path outside allowedDirectories: ${targetPath}`);
  }
}

export function pathTouchesBannedHomeState(targetPath, home = os.homedir()) {
  const resolved = path.resolve(targetPath);
  for (const name of BANNED_HOME_STATE_DIRS) {
    const banned = path.join(home, name);
    if (resolved === banned || resolved.startsWith(banned + path.sep)) return banned;
  }
  return null;
}

export function assertIsolatedStatePath(targetPath, { home = os.homedir() } = {}) {
  if (!targetPath || targetPath === ':memory:') {
    throw new SnapshotPathError('snapshot dir is required (isolated tmp path)');
  }
  const banned = pathTouchesBannedHomeState(targetPath, home);
  if (banned) {
    throw new SnapshotPathError(
      `refusing to write file-engine state under ${banned}; pass an isolated tmp path`,
    );
  }
}

export function ensureDirSync(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}
