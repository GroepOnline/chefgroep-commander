/**
 * TRANSITIONAL in-process Node search (CHE-162 / ADR-0004 / CHE-165 remainder).
 *
 * Embedded ignore-aware regex search in commanderd is source-stub only until
 * platform/CI builds the daemon. Do not delete this JS fallback. No vscode
 * search helper package, no external `rg` binary, no cargo/rustc on laptop joep.
 *
 * Walk kernel: `./search-core.js`. This class owns sessions and mcp-compat
 * `validatePath` (allowlist + realpath).
 */
import { validatePath } from './tools/filesystem.js';
import { DEFAULT_MAX, walkSearch } from './search-core.js';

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

    try {
      const walked = await walkSearch({
        rootPath: validPath,
        pattern: options.pattern,
        searchType: options.searchType,
        filePattern: options.filePattern,
        ignoreCase: options.ignoreCase,
        maxResults,
        includeHidden: options.includeHidden,
        earlyTermination: options.earlyTermination,
        literalSearch: options.literalSearch,
        deadline,
        validatePath,
        isCancelled: () => session.cancelled,
      });
      session.results = walked.results;
      session.totalMatches = walked.totalMatches;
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
