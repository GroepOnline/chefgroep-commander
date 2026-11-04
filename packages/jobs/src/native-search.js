import { spawn } from 'node:child_process';
import { buildChildEnv } from './env.js';
import { normalizeMaxResults } from './search-limits.js';
import { assertSearchPattern } from './search-pattern.js';

// e75d7fb4: mirror the facade's per-file byte cap; the native engine clamps
// to the same ceiling (crates/commanderd/src/search.rs MAX_FILE_BYTES).
const MAX_SEARCH_FILE_BYTES = 16 * 1024 * 1024;

function normalizeMaxFileBytes(value) {
  if (value == null) return MAX_SEARCH_FILE_BYTES;
  const raw = Number(value);
  if (!Number.isFinite(raw) || raw < 0) return MAX_SEARCH_FILE_BYTES;
  return Math.min(MAX_SEARCH_FILE_BYTES, Math.trunc(raw));
}

export function searchWithCommanderd({ commanderdPath, request, timeoutMs = 30_000 } = {}) {
  if (!commanderdPath) throw new Error('commanderdPath is required');
  if (!request?.rootPath || request?.pattern == null || !request?.searchType) {
    throw new Error('native search requires rootPath, pattern and searchType');
  }
  assertSearchPattern(request.pattern, {
    searchType: request.searchType,
    literalSearch: request.literalSearch,
  });
  const effectiveTimeoutMs = request.timeout ?? timeoutMs;
  const nativeRequest = {
    ...request,
    maxResults: normalizeMaxResults(request.maxResults),
    maxFileBytes: normalizeMaxFileBytes(request.maxFileBytes),
    timeout: effectiveTimeoutMs,
  };
  return new Promise((resolve, reject) => {
    const child = spawn(commanderdPath, ['search-json'], {
      env: buildChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) child.kill('SIGKILL');
    }, Math.max(1, Number(effectiveTimeoutMs) + 2_000));
    const stdoutDecoder = new TextDecoder();
    const stderrDecoder = new TextDecoder();
    child.stdout.on('data', (buf) => { stdout += stdoutDecoder.decode(buf, { stream: true }); });
    child.stderr.on('data', (buf) => { stderr += stderrDecoder.decode(buf, { stream: true }); });
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    child.on('error', (error) => {
      fail(error);
    });
    child.stdin.on('error', (error) => fail(error));
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdout += stdoutDecoder.decode();
      stderr += stderrDecoder.decode();
      if (code !== 0) {
        reject(new Error(`commanderd search-json failed (${code ?? signal ?? 'unknown'}): ${stderr.trim()}`));
        return;
      }
      try {
        const value = JSON.parse(stdout);
        if (
          !value || typeof value !== 'object' ||
          !Array.isArray(value.results) || value.backend !== 'commanderd-native' ||
          !Number.isSafeInteger(value.totalResults) || value.totalResults < 0 ||
          typeof value.runtime !== 'number' || !Number.isFinite(value.runtime) ||
          typeof value.truncated !== 'boolean' || typeof value.timedOut !== 'boolean'
        ) {
          throw new Error('invalid commanderd search response');
        }
        resolve(value);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(nativeRequest));
  });
}
