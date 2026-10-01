/**
 * Commander search facade. Native `commanderd search-json` is authoritative when
 * COMMANDER_COMMANDERD_BIN is configured. The search-core worker remains the
 * local compatibility fallback when native Commander is not configured.
 * No vscode search helper package and no external `rg` binary.
 */
import { searchWithCommanderd } from '../../jobs/src/native-search.js';
import { normalizeMaxResults } from '../../jobs/src/search-limits.js';
import { assertSearchPattern } from '../../jobs/src/search-pattern.js';
import { validatePath } from './tools/filesystem.js';
import {
  DEFAULT_MAX,
  DEFAULT_MAX_SEARCH_FILE_BYTES,
  clampMaxFileBytes,
} from './search-core.js';
import { Worker } from 'node:worker_threads';

export const SEARCH_BACKEND = 'commanderd-native-preferred' as const;
export const SEARCH_COMPAT_FALLBACK = 'node-transitional';
export const SEARCH_PREVIEW_RESULTS = 10;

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
  maxFileBytes?: number;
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
  worker?: Worker;
  cancelWorker?: () => void;
}

type SearchReadResult = {
  results: SearchResult[];
  offset: number;
  nextOffset?: number;
  returnedCount: number;
  totalResults: number;
  totalMatches: number;
  isComplete: boolean;
  isError: boolean;
  error?: string;
  hasMoreResults: boolean;
  runtime: number;
  wasIncomplete?: boolean;
};

const SEARCH_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
(async () => {
  try {
    const { walkSearch } = await import(workerData.searchCoreUrl);
    const root = workerData.options.rootPath;
    const rootResolved = require('node:path').resolve(root);
    const validatePath = async (candidate) => {
      const real = await require('node:fs/promises').realpath(candidate);
      const resolved = require('node:path').resolve(real);
      if (resolved !== rootResolved && !resolved.startsWith(rootResolved + require('node:path').sep)) {
        throw new Error('search path escaped root');
      }
      return real;
    };
    const result = await walkSearch({
      ...workerData.options,
      validatePath,
      isCancelled: () => false,
    });
    parentPort.postMessage({ type: 'result', result });
  } catch (error) {
    parentPort.postMessage({
      type: 'error',
      error: error instanceof Error ? error.message : String(error),
    });
  }
})();
`;

export class SearchManager {
  private sessions = new Map<string, InternalSession>();
  private sessionCounter = 0;

  private runWorker(session: InternalSession, options: SearchSessionOptions, deadline: number | null) {
    return new Promise<{ results: SearchResult[]; totalMatches: number }>((resolve, reject) => {
      const worker = new Worker(SEARCH_WORKER_SOURCE, {
        eval: true,
        workerData: {
          searchCoreUrl: new URL('./search-core.js', import.meta.url).href,
          options: {
            rootPath: session.options.rootPath,
            pattern: options.pattern,
            searchType: options.searchType,
            filePattern: options.filePattern,
            ignoreCase: options.ignoreCase,
            maxResults: options.maxResults,
            includeHidden: options.includeHidden,
            earlyTermination: options.earlyTermination,
            literalSearch: options.literalSearch,
            deadline,
            maxFileBytes: clampMaxFileBytes(options.maxFileBytes ?? DEFAULT_MAX_SEARCH_FILE_BYTES),
          },
        },
      });
      session.worker = worker;
      let settled = false;
      const timeoutMs = options.timeout != null && Number.isFinite(options.timeout)
        ? Math.max(1, options.timeout)
        : null;
      const timer = timeoutMs == null ? null : setTimeout(() => {
        if (settled) return;
        settled = true;
        session.worker = undefined;
        session.cancelWorker = undefined;
        reject(new Error(`Search timed out after ${timeoutMs}ms`));
        void worker.terminate();
      }, timeoutMs);
      const stopWorker = () => {
        session.worker = undefined;
        session.cancelWorker = undefined;
        worker.unref();
        void worker.terminate();
      };
      session.cancelWorker = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        stopWorker();
        reject(new Error('Search terminated'));
      };
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        stopWorker();
        fn();
      };
      worker.on('message', (message: { type: string; result?: { results: SearchResult[]; totalMatches: number }; error?: string }) => {
        if (message.type === 'result' && message.result) {
          finish(() => resolve(message.result!));
        } else if (message.type === 'error') {
          finish(() => reject(new Error(message.error || 'Search worker failed')));
        }
      });
      worker.on('error', (error) => finish(() => reject(error)));
      worker.on('exit', (code) => {
        if (settled) return;
        finish(() => reject(new Error(
          code === 0
            ? 'Search worker exited before returning a result'
            : `Search worker exited with code ${code}`,
        )));
      });
    });
  }

  async startSearch(options: SearchSessionOptions) {
    assertSearchPattern(options.pattern, {
      searchType: options.searchType,
      literalSearch: options.literalSearch,
    });
    const sessionId = `search_${++this.sessionCounter}_${Date.now()}`;
    const validPath = await validatePath(options.rootPath);
    const maxResults = normalizeMaxResults(options.maxResults);
    const maxFileBytes = clampMaxFileBytes(options.maxFileBytes);
    const normalizedOptions = { ...options, rootPath: validPath, maxResults, maxFileBytes };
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
        session.cursor = Math.min(session.results.length, SEARCH_PREVIEW_RESULTS);
        return {
          sessionId,
          isComplete: true,
          isError: false,
          results: session.results.slice(0, Math.min(maxResults, SEARCH_PREVIEW_RESULTS)),
          totalResults: session.totalMatches,
          totalMatches: session.totalMatches,
          nextOffset: Math.min(session.results.length, SEARCH_PREVIEW_RESULTS),
          runtime: native.runtime,
          backend: native.backend,
          truncated: Boolean(native.truncated),
          timedOut: Boolean(native.timedOut),
        };
      } catch (err) {
        session.isError = true;
        session.error = err instanceof Error ? err.message : String(err);
        session.isComplete = true;
        throw err;
      }
    }

    const timeoutMs = options.timeout != null && Number.isFinite(options.timeout)
      ? Math.max(1, options.timeout)
      : null;
    const deadline = timeoutMs == null ? null : Date.now() + timeoutMs;

    try {
      const walked = await this.runWorker(session, normalizedOptions, deadline);
      session.results = walked.results;
      session.totalMatches = walked.totalMatches;
      session.cursor = Math.min(session.results.length, SEARCH_PREVIEW_RESULTS);
      session.isComplete = true;
    } catch (err) {
      if (!session.cancelled) {
        session.isError = true;
        session.error = err instanceof Error ? err.message : String(err);
      }
      session.isComplete = true;
    }

    return {
      sessionId,
      isComplete: session.isComplete,
      isError: session.isError,
      results: session.results.slice(0, Math.min(maxResults, SEARCH_PREVIEW_RESULTS)),
      totalResults: session.results.length,
      totalMatches: session.totalMatches,
      nextOffset: Math.min(session.results.length, SEARCH_PREVIEW_RESULTS),
      error: session.error,
      runtime: Date.now() - session.startTime,
      backend: SEARCH_COMPAT_FALLBACK,
    };
  }

  readSearchResults(sessionId: string, offset?: number, length = 100): SearchReadResult {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown search session: ${sessionId}`);
    const effectiveOffset = offset === undefined ? session.cursor : offset;
    if (!Number.isInteger(effectiveOffset) || !Number.isInteger(length) || length < 0) {
      throw new Error('Search pagination offset and length must be integers; length must be non-negative');
    }
    const allResults = session.results;
    const slice = effectiveOffset < 0
      ? allResults.slice(-Math.abs(effectiveOffset))
      : allResults.slice(effectiveOffset, effectiveOffset + length);
    const nextOffset = effectiveOffset >= 0 ? effectiveOffset + slice.length : undefined;
    if (offset === undefined && nextOffset !== undefined) session.cursor = nextOffset;
    session.lastReadTime = Date.now();
    return {
      results: slice,
      offset: effectiveOffset,
      nextOffset,
      returnedCount: slice.length,
      totalResults: allResults.length,
      totalMatches: session.totalMatches,
      isComplete: session.isComplete,
      isError: session.isError && Boolean(session.error?.trim()),
      error: session.error?.trim() || undefined,
      hasMoreResults: effectiveOffset >= 0 && (effectiveOffset + length < allResults.length || !session.isComplete),
      runtime: Date.now() - session.startTime,
    };
  }

  terminateSearch(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session || session.isComplete) return false;
    session.cancelled = true;
    session.isComplete = true;
    session.cancelWorker?.();
    void session.worker?.terminate();
    return true;
  }

  listSearches() {
    return [...this.sessions.values()].map((s) => ({
      sessionId: s.id,
      isComplete: s.isComplete,
      isError: s.isError,
      totalResults: s.totalMatches,
      runtime: Date.now() - s.startTime,
      searchType: s.options.searchType,
      pattern: s.options.pattern,
    }));
  }

  listSearchSessions() {
    return this.listSearches().map((session) => ({
      ...session,
      id: session.sessionId,
    }));
  }
}

export const searchManager = new SearchManager();
