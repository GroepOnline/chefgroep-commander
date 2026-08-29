import fs from 'node:fs/promises';
import path from 'node:path';
import { assertSearchPattern } from './search-pattern.js';

const SKIP_DIRS = new Set(['node_modules', '.git']);
const DEFAULT_MAX = 500;

export function globToRegExp(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

export function buildContentRegex(pattern, opts = {}) {
  const ignoreCase = opts.ignoreCase !== false;
  if (opts.literalSearch) {
    const esc = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(esc, ignoreCase ? 'i' : '');
  }
  return new RegExp(pattern, ignoreCase ? 'i' : '');
}

function compareNames(a, b) {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

export async function searchInProcess({
  rootPath,
  pattern,
  searchType,
  filePattern,
  ignoreCase,
  maxResults = DEFAULT_MAX,
  includeHidden = false,
  timeout,
  earlyTermination = false,
  literalSearch = false,
  validatePath = async (filePath) => filePath,
  isCancelled = () => false,
} = {}) {
  assertSearchPattern(pattern, { searchType, literalSearch });
  if (timeout === 0) {
    return {
      results: [],
      totalMatches: 0,
      truncated: false,
      timedOut: true,
      runtime: 0,
    };
  }
  const started = Date.now();
  const limit = Number.isFinite(maxResults) ? Math.max(1, Math.trunc(maxResults)) : DEFAULT_MAX;
  // Probe one extra match so `truncated` means there is demonstrably more
  // output, rather than merely reaching the requested page size.
  const scanLimit = limit + 1;
  const results = [];
  let totalMatches = 0;
  let timedOut = false;
  let earlyTerminated = false;
  const deadline = timeout === undefined || timeout === null ? null : Date.now() + timeout;
  const fileRe = filePattern ? globToRegExp(filePattern) : null;
  const nameNeedle = ignoreCase === false ? pattern : pattern.toLowerCase();
  const contentRe = searchType === 'content' ? buildContentRegex(pattern, { ignoreCase, literalSearch }) : null;

  const stop = () => {
    if (isCancelled() || earlyTerminated || results.length >= scanLimit) return true;
    if (deadline && Date.now() > deadline) {
      timedOut = true;
      return true;
    }
    return false;
  };

  const walk = async (dir) => {
    if (stop()) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort(compareNames);
    for (const ent of entries) {
      if (stop()) break;
      if (!includeHidden && ent.name.startsWith('.')) continue;
      if (SKIP_DIRS.has(ent.name)) continue;
      if (ent.isSymbolicLink() || (!ent.isDirectory() && !ent.isFile())) continue;
      const full = path.join(dir, ent.name);
      let validated;
      try {
        validated = await validatePath(full);
      } catch {
        continue;
      }
      if (ent.isDirectory()) {
        await walk(validated);
        continue;
      }
      if (fileRe && !fileRe.test(ent.name)) continue;
      if (searchType === 'files') {
        const hay = ignoreCase === false ? ent.name : ent.name.toLowerCase();
        if (hay.includes(nameNeedle)) {
          results.push({ file: validated, type: 'file' });
          totalMatches++;
          if (earlyTermination && hay === nameNeedle) {
            earlyTerminated = true;
            return;
          }
        }
        continue;
      }
      let text;
      try {
        text = await fs.readFile(validated, 'utf8');
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      if (lines.at(-1) === '') lines.pop();
      for (let i = 0; i < lines.length; i++) {
        if (stop()) break;
        if (contentRe.test(lines[i])) {
          results.push({
            file: validated,
            line: i + 1,
            match: lines[i].slice(0, 200),
            type: 'content',
          });
          totalMatches++;
        }
      }
    }
  };

  await walk(rootPath);
  return {
    results: results.slice(0, limit),
    totalMatches,
    truncated: results.length > limit && !earlyTerminated,
    timedOut,
    runtime: Date.now() - started,
  };
}
