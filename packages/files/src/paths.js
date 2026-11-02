import fs from 'node:fs';
import fsp from 'node:fs/promises';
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
 * A single "/" is NOT donor world-open. It only matches when `allowRoot` is true
 * (trusted class + fs.read:/ or fs.write:/).
 */
export function isPathAllowed(targetPath, allowedDirectories, { allowRoot = false } = {}) {
  const dirs = Array.isArray(allowedDirectories) ? allowedDirectories : [];
  if (dirs.length === 0) return false;
  const normalizedTarget = normalizeDir(targetPath);
  return dirs.some((dir) => {
    if (dir === '/' || dir === path.sep) return allowRoot === true;
    const allowed = normalizeDir(expandHome(dir));
    if (!allowed) return false;
    return normalizedTarget === allowed || normalizedTarget.startsWith(allowed + path.sep);
  });
}

export function assertAllowed(targetPath, allowedDirectories, { allowRoot = false } = {}) {
  const dirs = Array.isArray(allowedDirectories) ? allowedDirectories : [];
  if (dirs.length === 0) {
    throw new AllowlistError(
      'Access denied: allowedDirectories is empty. Commander requires explicit directory allowlisting (fail-closed).',
    );
  }
  if (!isPathAllowed(targetPath, dirs, { allowRoot })) {
    const onlyRoot = dirs.every((d) => d === '/' || d === path.sep);
    if (onlyRoot && !allowRoot) {
      throw new AllowlistError(
        'Access denied: allowedDirectories "/" is fail-closed without trusted class and fs.read:/ (or fs.write:/).',
      );
    }
    throw new AllowlistError(`Access denied: path outside allowedDirectories: ${targetPath}`);
  }
}

/**
 * Canonical containment (findings 716bb599 / 81c9393a): the lexical allowlist
 * does not constrain symlinked directory components, so a permitted path can
 * resolve outside the authorized roots. Resolve the deepest existing ancestor
 * of the target with fs.realpath and require the canonical location to stay
 * inside the allowlist. For existing targets the final component's symlinks
 * are resolved too; a component created after this check is a residual race
 * (documented in the security PR) that only a descriptor-relative open could
 * fully close.
 */
export async function assertCanonicalAllowed(
  targetPath,
  allowedDirectories,
  { allowRoot = false } = {}
) {
  let current = path.resolve(targetPath);
  const root = path.parse(current).root;
  for (;;) {
    try {
      const canonical = await fsp.realpath(current);
      assertAllowed(canonical, allowedDirectories, { allowRoot });
      return canonical;
    } catch (err) {
      if (err instanceof AllowlistError) throw err;
      if (err && err.code === 'ENOENT' && current !== root) {
        current = path.dirname(current);
        continue;
      }
      if (err && err.code === 'ENOENT') {
        throw new AllowlistError(
          `Access denied: path cannot be canonically resolved: ${targetPath}`,
        );
      }
      throw new AllowlistError(
        `Access denied: canonical resolution failed for ${targetPath}: ${err?.code ?? err}`,
      );
    }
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
