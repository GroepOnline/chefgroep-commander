/**
 * TRANSITIONAL in-process Node search (CHE-162 / ADR-0004 / CHE-165 remainder).
 *
 * Embedded ignore-aware regex search in commanderd is source-stub only until
 * platform/CI builds the daemon. Do not delete this JS fallback. No vscode
 * search helper package, no external `rg` binary, no cargo/rustc on laptop joep.
 */
import fs from 'fs/promises';
import path from 'path';
import { validatePath } from './tools/filesystem.js';

export const SEARCH_BACKEND = 'node-transitional' as const;
export const SEARCH_RUST_REMAINDER =
  'CHE-165 remainder: embedded ignore-aware regex search in commanderd waits for platform/CI builds. Keep this Node fallback.';

export interface SearchResult {
  file: string;
  line?: number;
  match?: string;
  type: 'file' | 'content';
}

export interface SearchSessionOptions {
  rootPath: string;
  pattern: string;
  searchType: 'files' | 'content';
  filePattern?: string;
  ignoreCase?: boolean;
  maxResults?: number;
  includeHidden?: boolean;
  contextLines?: number;
  timeout?: number;
  earlyTermination?: boolean;
  literalSearch?: boolean;
}

interface InternalSession {
  id: string;
  results: SearchResult[];
  isComplete: boolean;
  isError: boolean;
  error?: string;
  startTime: number;
  lastReadTime: number;
  options: SearchSessionOptions;
  totalMatches: number;
  cursor: number;
  cancelled: boolean;
}

const SKIP_DIRS = new Set(['node_modules', '.git']);
const DEFAULT_MAX = 500;

function globToRegExp(glob: string): RegExp {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

function buildContentRegex(
  pattern: string,
  opts: { ignoreCase?: boolean; literalSearch?: boolean } = {},
): RegExp {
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

export class SearchManager {
  private sessions = new Map<string, InternalSession>();
  private sessionCounter = 0;

  async startSearch(options: SearchSessionOptions) {
    const sessionId = `search_${++this.sessionCounter}_${Date.now()}`;
    const validPath = await validatePath(options.rootPath);
    const maxResults = options.maxResults ?? DEFAULT_MAX;
    const session: InternalSession = {
      id: sessionId,
      results: [],
      isComplete: false,
      isError: false,
      startTime: Date.now(),
      lastReadTime: Date.now(),
      options: { ...options, rootPath: validPath },
      totalMatches: 0,
      cursor: 0,
      cancelled: false,
    };
    this.sessions.set(sessionId, session);

    const deadline = options.timeout ? Date.now() + options.timeout : null;
    const fileRe = options.filePattern ? globToRegExp(options.filePattern) : null;
    const nameNeedle = options.ignoreCase === false ? options.pattern : options.pattern.toLowerCase();

    const walk = async (dir: string): Promise<void> => {
      if (session.cancelled || session.results.length >= maxResults) return;
      if (deadline && Date.now() > deadline) {
        session.isComplete = true;
        return;
      }
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (session.cancelled || session.results.length >= maxResults) break;
        if (!options.includeHidden && ent.name.startsWith('.')) continue;
        if (SKIP_DIRS.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        let validated: string;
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
        if (options.searchType === 'files') {
          const hay = options.ignoreCase === false ? ent.name : ent.name.toLowerCase();
          if (hay.includes(nameNeedle)) {
            session.results.push({ file: validated, type: 'file' });
            session.totalMatches++;
            if (options.earlyTermination && hay === nameNeedle) {
              session.isComplete = true;
              return;
            }
          }
          continue;
        }
        let text: string;
        try {
          text = await fs.readFile(validated, 'utf8');
        } catch {
          continue;
        }
        const re = buildContentRegex(options.pattern, options);
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (session.results.length >= maxResults) break;
          if (re.test(lines[i])) {
            session.results.push({
              file: validated,
              line: i + 1,
              match: lines[i].slice(0, 200),
              type: 'content',
            });
            session.totalMatches++;
          }
        }
      }
    };

    try {
      await walk(validPath);
      session.isComplete = true;
    } catch (err) {
      session.isError = true;
      session.error = err instanceof Error ? err.message : String(err);
      session.isComplete = true;
    }

    return {
      sessionId,
      isComplete: session.isComplete,
      isError: session.isError,
      results: session.results.slice(0, maxResults),
      totalResults: session.totalMatches,
      runtime: Date.now() - session.startTime,
    };
  }

  readSearchResults(sessionId: string, { maxResults = 100 }: { maxResults?: number } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown search session: ${sessionId}`);
    const slice = session.results.slice(session.cursor, session.cursor + maxResults);
    session.cursor += slice.length;
    session.lastReadTime = Date.now();
    return {
      results: slice,
      isComplete: session.isComplete && session.cursor >= session.results.length,
      totalResults: session.totalMatches,
      runtime: Date.now() - session.startTime,
    };
  }

  terminateSearch(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.cancelled = true;
    session.isComplete = true;
    return true;
  }

  listSearches() {
    return [...this.sessions.values()].map((s) => ({
      sessionId: s.id,
      isComplete: s.isComplete,
      totalResults: s.totalMatches,
      runtime: Date.now() - s.startTime,
      searchType: s.options.searchType,
      pattern: s.options.pattern,
    }));
  }
}

export const searchManager = new SearchManager();
