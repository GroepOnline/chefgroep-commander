/**
 * TRANSITIONAL Node search kernel (CHE-165 remainder).
 *
 * Callers must pass `validatePath` that enforces allowedDirectories and realpath.
 * This module has no config, home, or MCP imports so it can be measured in isolation.
 * Do not spawn `rg` or import `@vscode/ripgrep`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeMaxResults } from '../../jobs/src/search-limits.js';

export const SKIP_DIRS = new Set(['node_modules', '.git']);
export const DEFAULT_MAX = 500;
// Keep untrusted paths (including FIFOs) from turning a search into an
// unbounded read. The native commanderd search will expose the same bound.
export const MAX_SEARCH_FILE_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_SEARCH_FILE_BYTES = MAX_SEARCH_FILE_BYTES;

/**
 * Normalize a caller supplied file bound. This is a security limit, not a
 * tuning hint: callers can lower it, but can never raise it above 16 MiB.
 */
export function clampMaxFileBytes(value) {
  if (value == null || !Number.isFinite(value)) return MAX_SEARCH_FILE_BYTES;
  return Math.max(0, Math.min(MAX_SEARCH_FILE_BYTES, Math.trunc(value)));
}

export function isUnderRoot(candidate, root) {
  const resolved = path.resolve(candidate);
  const base = path.resolve(root);
  // The filesystem root has no separator to append: `/${path.sep}` would be
  // `//` and would incorrectly reject every child of `/`. Keep the exact
  // component-boundary check for all non-root directories.
  const filesystemRoot = path.parse(base).root;
  return base === filesystemRoot || resolved === base || resolved.startsWith(base + path.sep);
}

export function globToRegExp(glob) {
  const esc = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

export function buildContentRegex(pattern, opts = {}) {
  const ignoreCase = opts.ignoreCase !== false;
  if (opts.literalSearch) {
    const esc = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(esc, ignoreCase ? 'i' : '');
  }
  try {
    return new RegExp(pattern, ignoreCase ? 'i' : '');
  } catch {
    const esc = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(esc, ignoreCase ? 'i' : '');
  }
}

function hasSkippedCanonicalComponent(candidate, root) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative
    .split(path.sep)
    .some((component) => component.length > 0 && SKIP_DIRS.has(component));
}

async function readRegularFile(filePath, maxBytes) {
  let handle;
  try {
    // O_NONBLOCK prevents opening a FIFO from waiting forever. O_NOFOLLOW
    // closes the symlink-replacement race after canonical path validation.
    handle = await fs.open(
      filePath,
      fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW
    );
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > maxBytes) return null;

    // Do not use the unbounded bulk-read helper here. The stat above and the read are
    // necessarily separate operations, so a file can grow after stat. Size the
    // buffer from the observed file length (plus one byte as a growth sentinel)
    // rather than the caller's full cap, and fail closed on any post-stat growth.
    const observedSize = stats.size;
    const buffer = Buffer.allocUnsafe(Math.min(maxBytes + 1, observedSize + 1));
    let bytesReadTotal = 0;
    while (bytesReadTotal < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        bytesReadTotal,
        buffer.length - bytesReadTotal,
        bytesReadTotal
      );
      if (bytesRead === 0) break;
      bytesReadTotal += bytesRead;
    }
    if (bytesReadTotal > observedSize || bytesReadTotal > maxBytes) return null;
    return buffer.subarray(0, bytesReadTotal).toString('utf8');
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * @param {{
 *   rootPath: string,
 *   pattern: string,
 *   searchType: 'files' | 'content',
 *   filePattern?: string,
 *   ignoreCase?: boolean,
 *   maxResults?: number,
 *   includeHidden?: boolean,
 *   earlyTermination?: boolean,
 *   literalSearch?: boolean,
 *   deadline?: number | null,
 *   validatePath: (p: string) => Promise<string>,
 *   isCancelled?: () => boolean,
 *   maxFileBytes?: number,
 * }} options
 * @returns {Promise<{ results: object[], totalMatches: number, filesVisited: number, dirsVisited: number }>}
 */
export async function walkSearch(options) {
  const maxResults = normalizeMaxResults(options.maxResults);
  const results = [];
  let totalMatches = 0;
  let filesVisited = 0;
  let dirsVisited = 0;
  const fileRe = options.filePattern ? globToRegExp(options.filePattern) : null;
  const nameNeedle = options.ignoreCase === false ? options.pattern : options.pattern.toLowerCase();
  const validatePath = options.validatePath;
  const isCancelled = options.isCancelled ?? (() => false);
  const deadline = options.deadline ?? null;
  const maxFileBytes = clampMaxFileBytes(options.maxFileBytes);
  let completeEarly = false;
  const contentRe =
    options.searchType === 'content' ? buildContentRegex(options.pattern, options) : null;
  const literalNeedle =
    options.searchType === 'content' && options.literalSearch
      ? options.ignoreCase === false
        ? options.pattern
        : options.pattern.toLowerCase()
      : null;

  const visitedDirs = new Set();
  const pastDeadline = () => deadline !== null && Date.now() > deadline;
  const shouldStop = () =>
    completeEarly || isCancelled() || results.length >= maxResults || pastDeadline();

  // `dirContained`: parent `dir` is already under rootPath. Skip redundant
  // isUnderRoot on join(dir, name) for non-symlinks, but always validatePath
  // before descending into directories or reading files (allowlist + realpath).
  const walk = async (dir, dirContained) => {
    if (shouldStop()) return;
    let canonicalDir;
    try {
      canonicalDir = await fs.realpath(dir);
    } catch {
      return;
    }
    if (!isUnderRoot(canonicalDir, options.rootPath)) return;
    if (hasSkippedCanonicalComponent(canonicalDir, options.rootPath)) return;
    if (visitedDirs.has(canonicalDir)) return;
    visitedDirs.add(canonicalDir);
    dirsVisited += 1;
    let entries;
    try {
      entries = await fs.readdir(canonicalDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (shouldStop()) break;
      if (ent.name === '.' || ent.name === '..') continue;
      if (!options.includeHidden && ent.name.startsWith('.')) continue;
      if (SKIP_DIRS.has(ent.name)) continue;
      const full = path.join(canonicalDir, ent.name);
      let validated;

      if (ent.isSymbolicLink()) {
        try {
          validated = await validatePath(full);
        } catch {
          continue;
        }
        if (!isUnderRoot(validated, options.rootPath)) continue;
        let st;
        try {
          st = await fs.stat(validated);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          if (hasSkippedCanonicalComponent(validated, options.rootPath)) continue;
          await walk(validated, true);
          continue;
        }
      } else if (ent.isDirectory()) {
        if (!dirContained && !isUnderRoot(full, options.rootPath)) continue;
        try {
          validated = await validatePath(full);
        } catch {
          continue;
        }
        if (!isUnderRoot(validated, options.rootPath)) continue;
        await walk(validated, true);
        continue;
      } else {
        if (!dirContained && !isUnderRoot(full, options.rootPath)) continue;
        try {
          validated = await validatePath(full);
        } catch {
          continue;
        }
        if (!isUnderRoot(validated, options.rootPath)) continue;
      }

      if (validated === undefined) continue;
      if (hasSkippedCanonicalComponent(validated, options.rootPath)) continue;
      // Verify that a candidate is a bounded regular file before counting it
      // or attempting content reads. This also excludes FIFOs/devices.
      let fileStats;
      try {
        fileStats = await fs.stat(validated);
      } catch {
        continue;
      }
      if (!fileStats.isFile() || fileStats.size > maxFileBytes) continue;
      filesVisited += 1;
      if (fileRe && !fileRe.test(ent.name)) continue;
      if (options.searchType === 'files') {
        const hay = options.ignoreCase === false ? ent.name : ent.name.toLowerCase();
        if (hay.includes(nameNeedle)) {
          results.push({ file: validated, type: 'file' });
          totalMatches += 1;
          if (options.earlyTermination && hay === nameNeedle) {
            completeEarly = true;
            return;
          }
        }
        continue;
      }
      const text = await readRegularFile(validated, maxFileBytes);
      if (text === null) continue;
      if (shouldStop()) break;
      if (literalNeedle !== null) {
        const hay = options.ignoreCase === false ? text : text.toLowerCase();
        if (!hay.includes(literalNeedle)) continue;
        let from = 0;
        let line = 1;
        let lineStart = 0;
        while (results.length < maxResults && !shouldStop()) {
          const idx = hay.indexOf(literalNeedle, from);
          if (idx < 0) break;
          for (let i = from; i < idx; i += 1) {
            if (text.charCodeAt(i) === 10) {
              line += 1;
              lineStart = i + 1;
            }
          }
          let lineEnd = text.indexOf('\n', idx);
          if (lineEnd === -1) lineEnd = text.length;
          let lineText = text.slice(lineStart, lineEnd);
          if (lineText.endsWith('\r')) lineText = lineText.slice(0, -1);
          results.push({
            file: validated,
            line,
            match: lineText.slice(0, 200),
            type: 'content',
          });
          totalMatches += 1;
          if (lineEnd < text.length) {
            line += 1;
            lineStart = lineEnd + 1;
          }
          from = lineEnd + 1;
        }
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (shouldStop()) break;
        if (contentRe.test(lines[i])) {
          results.push({
            file: validated,
            line: i + 1,
            match: lines[i].slice(0, 200),
            type: 'content',
          });
          totalMatches += 1;
        }
      }
    }
  };

  await walk(options.rootPath, true);
  return { results, totalMatches, filesVisited, dirsVisited };
}
