/**
 * Commander search facade. Native `commanderd search-json` is authoritative when
 * COMMANDER_COMMANDERD_BIN is configured. The in-process Node walker remains a
 * local compatibility fallback only when native Commander is not configured.
 * No vscode search helper package and no external `rg` binary.
 */
import { searchWithCommanderd } from '../../jobs/src/native-search.js';
import { searchInProcess } from '../../jobs/src/node-search-fallback.js';
import { normalizeMaxResults } from '../../jobs/src/search-limits.js';
import { assertSearchPattern } from '../../jobs/src/search-pattern.js';
import { validatePath } from './tools/filesystem.js';

export const SEARCH_BACKEND = 'commanderd-native-preferred' as const;
export const SEARCH_COMPAT_FALLBACK = 'node-in-process';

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
    assertSearchPattern(options.pattern, {
      searchType: options.searchType,
      literalSearch: options.literalSearch,
    });
    const sessionId = `search_${++this.sessionCounter}_${Date.now()}`;
    const validPath = await validatePath(options.rootPath);
    const maxResults = normalizeMaxResults(options.maxResults);
    const normalizedOptions = { ...options, rootPath: validPath, maxResults };
    const session: InternalSession = {
      id: sessionId,
      results: [],
      isComplete: false,
      isError: false,
      startTime: Date.now(),
      lastReadTime: Date.now(),
      options: normalizedOptions,
      totalMatches: 0,
      cursor: 0,
      cancelled: false,
    };
    this.sessions.set(sessionId, session);

    const commanderdPath = process.env.COMMANDER_COMMANDERD_BIN;
    if (commanderdPath) {
      try {
        const native = await searchWithCommanderd({
          commanderdPath,
          timeoutMs: normalizedOptions.timeout ?? 30_000,
          request: normalizedOptions,
        });
        session.results = native.results;
        session.totalMatches = native.totalResults;
        session.isComplete = true;
        return {
          sessionId,
          isComplete: true,
          isError: false,
          results: session.results.slice(0, maxResults),
          totalResults: session.totalMatches,
          runtime: native.runtime,
          backend: native.backend,
          truncated: Boolean(native.truncated),
          timedOut: Boolean(native.timedOut),
        };
      } catch (err) {
        session.isError = true;
        session.error = err instanceof Error ? err.message : String(err);
        session.isComplete = true;
        // Native is authoritative when configured. A bridge/spawn/protocol
        // failure must reach callers; an empty successful result would hide a
        // broken native runtime as "no matches".
        throw err;
      }
    }

    try {
      const fallback = await searchInProcess({
        rootPath: normalizedOptions.rootPath,
        pattern: normalizedOptions.pattern,
        searchType: normalizedOptions.searchType,
        filePattern: normalizedOptions.filePattern,
        ignoreCase: normalizedOptions.ignoreCase,
        maxResults,
        includeHidden: normalizedOptions.includeHidden,
        timeout: normalizedOptions.timeout,
        earlyTermination: normalizedOptions.earlyTermination,
        literalSearch: normalizedOptions.literalSearch,
        validatePath,
        isCancelled: () => session.cancelled,
      });
      session.results = fallback.results;
      session.totalMatches = fallback.totalMatches;
      session.isComplete = true;
      return {
        sessionId,
        isComplete: session.isComplete,
        isError: false,
        results: session.results.slice(0, maxResults),
        totalResults: session.totalMatches,
        runtime: fallback.runtime,
        backend: SEARCH_COMPAT_FALLBACK,
        truncated: Boolean(fallback.truncated),
        timedOut: Boolean(fallback.timedOut),
      };
    } catch (err) {
      session.isError = true;
      session.error = err instanceof Error ? err.message : String(err);
      session.isComplete = true;
      return {
        sessionId,
        isComplete: true,
        isError: true,
        results: [],
        totalResults: 0,
        runtime: Date.now() - session.startTime,
        backend: SEARCH_COMPAT_FALLBACK,
        truncated: false,
        timedOut: false,
        error: session.error,
      };
    }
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
