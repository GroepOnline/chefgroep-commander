/**
 * Headless filesystem tools for mcp-compat (CHE-162).
 * Text files only; no PDF/Excel/image handlers.
 */
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { isBinaryFile } from 'isbinaryfile';
import { withTimeout, runWithAbortableTimeout } from '../utils/withTimeout.js';
import { configManager } from '../config-manager.js';
import type { FileResult, MultiFileResult, ReadOptions } from '../utils/file-types.js';
import { FileEngine, isPathAllowed as filesIsPathAllowed } from '../../../files/src/index.js';
import { Policy } from '../../../policy/src/index.js';
import { getCompatAuditStore, getCompatIdentity } from '../protocol-adapter.js';

export type { FileResult, MultiFileResult, ReadOptions } from '../utils/file-types.js';

export const READ_OPERATION_TIMEOUT_MS = 3 * 60 * 1000;

const FILE_OPERATION_TIMEOUTS = {
  PATH_VALIDATION: 10_000,
} as const;

const READ_MULTIPLE_FILES_CONCURRENCY = 8;

interface ValidationContext {
  allowedDirectories: string[];
  canonicalAllowedDirs: string[];
  isRootAllowed: boolean;
  fileReadLineLimit: number;
}

function normalizePath(p: string): string {
  return path.normalize(expandHome(p)).toLowerCase();
}

function expandHome(filepath: string): string {
  if (filepath.startsWith('~/') || filepath === '~') {
    return path.join(os.homedir(), filepath.slice(1));
  }
  return filepath;
}

async function getAllowedDirs(): Promise<string[]> {
  const config = await configManager.getConfig();
  if (config.allowedDirectories && Array.isArray(config.allowedDirectories)) {
    return config.allowedDirectories;
  }
  return [];
}

let fileEngine: FileEngine | null = null;

export function resetFileEngineForTests(): void {
  fileEngine = null;
}

export function peekMutationFlags(args: unknown): { expectedHash?: string; dryRun: boolean } {
  const raw = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const options =
    raw.options && typeof raw.options === 'object'
      ? (raw.options as Record<string, unknown>)
      : {};
  const expectedHash = [raw.expected_hash, raw.expectedHash, options.expected_hash, options.expectedHash].find(
    (value) => typeof value === 'string',
  ) as string | undefined;
  const dryRun =
    raw.dry_run === true || raw.dryRun === true || options.dry_run === true || options.dryRun === true;
  return { expectedHash, dryRun };
}

export async function getFileEngine(): Promise<FileEngine> {
  getCompatIdentity();
  getCompatAuditStore();
  const allowedDirectories = await getAllowedDirs();
  const snapshotDir =
    process.env.COMMANDER_SNAPSHOT_DIR
    ?? path.join(os.tmpdir(), 'chefgroep-commander-snapshots', String(process.pid));
  if (!fileEngine) {
    fileEngine = new FileEngine({
      allowedDirectories,
      snapshotDir,
      policy: Policy.forMcp({
        allowedDirectories,
        principal: { id: 'mcp', kind: 'chatgpt' },
      }),
    });
  } else {
    fileEngine.setAllowedDirectories(allowedDirectories);
  }
  return fileEngine;
}

async function getCanonicalAllowedDirs(allowedDirectories?: string[]): Promise<string[]> {
  const dirs = allowedDirectories ?? (await getAllowedDirs());
  return Promise.all(dirs.map(async (dir) => {
    const expanded = expandHome(dir);
    const absolute = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(process.cwd(), expanded);
    try {
      return await fs.realpath(absolute);
    } catch {
      // Keep non-existent configured roots usable for create/write operations;
      // an existing requested path is always checked against canonical roots.
      return absolute;
    }
  }));
}

async function createValidationContext(): Promise<ValidationContext> {
  const config = await configManager.getConfig();
  const allowedDirectories =
    config.allowedDirectories && Array.isArray(config.allowedDirectories)
      ? config.allowedDirectories
      : [];
  const isRootAllowed = fileEngine?.policy?.worldOpen('read') === true;
  const canonicalAllowedDirs = await getCanonicalAllowedDirs(allowedDirectories);
  const fileReadLineLimit = config.fileReadLineLimit ?? 1000;
  return {
    allowedDirectories,
    canonicalAllowedDirs,
    isRootAllowed,
    fileReadLineLimit,
  };
}

async function validateParentDirectories(directoryPath: string): Promise<boolean> {
  const parentDir = path.dirname(directoryPath);
  if (parentDir === directoryPath) return false;
  try {
    await fs.realpath(parentDir);
    return true;
  } catch {
    return validateParentDirectories(parentDir);
  }
}

async function validatePathWithContext(
  requestedPath: string,
  ctx: ValidationContext,
): Promise<string> {
  const expanded = expandHome(requestedPath);
  const absolute = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(process.cwd(), expanded);

  if (ctx.allowedDirectories.length === 0) {
    throw new Error(
      'Access denied: allowedDirectories is empty. Commander requires explicit directory allowlisting (fail-closed).',
    );
  }
  if (!filesIsPathAllowed(absolute, ctx.allowedDirectories, { allowRoot: ctx.isRootAllowed })) {
    throw new Error(`Access denied: path outside allowedDirectories: ${absolute}`);
  }

  let real: string;
  try {
    real = await withTimeout(
      fs.realpath(absolute),
      FILE_OPERATION_TIMEOUTS.PATH_VALIDATION,
      'Path validation',
      null as unknown as string,
    );
  } catch {
    if (await validateParentDirectories(absolute)) {
      return absolute;
    }
    throw new Error(`Path validation failed for path: ${requestedPath}`);
  }

  // The lexical check above is insufficient for symlink roots. Re-resolve both
  // sides and authorize the canonical root against canonical allowlist roots
  // before handing it to native commanderd.
  if (!filesIsPathAllowed(real, ctx.canonicalAllowedDirs, { allowRoot: ctx.isRootAllowed })) {
    throw new Error(`Access denied: path outside allowedDirectories after canonicalization: ${absolute}`);
  }
  return real;
}

export async function validatePath(requestedPath: string): Promise<string> {
  const ctx = await createValidationContext();
  return validatePathWithContext(requestedPath, ctx);
}

async function getDefaultReadLength(): Promise<number> {
  const config = await configManager.getConfig();
  return config.fileReadLineLimit ?? 1000;
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

function formatReadOutput(content: string, offset: number, length: number): string {
  const lines = splitLines(content);
  if (offset < 0) {
    const tail = lines.slice(offset);
    return tail.join('\n');
  }
  return lines.slice(offset, offset + length).join('\n');
}

async function readFileWithContext(
  filePath: string,
  ctx: ValidationContext,
  offset = 0,
  length?: number,
): Promise<string> {
  const validPath = await validatePathWithContext(filePath, ctx);
  const readLength = length ?? ctx.fileReadLineLimit;
  if (await isBinaryFile(validPath)) {
    throw new Error('Binary files cannot be read as text in mcp-compat');
  }
  const content = await runWithAbortableTimeout(
    (signal) => fs.readFile(validPath, { encoding: 'utf8', signal }),
    READ_OPERATION_TIMEOUT_MS,
    `read ${filePath}`,
  );
  return formatReadOutput(content, offset, readLength);
}

export async function readFile(
  filePath: string,
  offset = 0,
  length?: number,
  _options?: ReadOptions,
): Promise<string> {
  const ctx = await createValidationContext();
  return readFileWithContext(filePath, ctx, offset, length);
}

export async function readFileInternal(filePath: string, offset = 0, length?: number): Promise<string> {
  const validPath = await validatePath(filePath);
  if (length === undefined) {
    length = await getDefaultReadLength();
  }
  const content = await runWithAbortableTimeout(
    (signal) => fs.readFile(validPath, { encoding: 'utf8', signal }),
    READ_OPERATION_TIMEOUT_MS,
    `internal read ${filePath}`,
  );
  if (offset === 0 && length >= Number.MAX_SAFE_INTEGER) {
    return content;
  }
  const lines = content.split(/(\r?\n)/);
  const joined: string[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    joined.push(lines[i] + (lines[i + 1] ?? ''));
  }
  return joined.slice(offset, offset + length).join('');
}

export async function writeFile(
  filePath: string,
  content: string,
  mode: 'rewrite' | 'append' = 'rewrite',
  options: { expectedHash?: string; dryRun?: boolean } = {},
) {
  const validPath = await validatePath(filePath);
  const engine = await getFileEngine();
  return engine.write(validPath, content, {
    mode: mode === 'append' ? 'append' : 'rewrite',
    expectedHash: options.expectedHash,
    dryRun: options.dryRun,
  });
}

export async function editFile(
  filePath: string,
  oldString: string,
  newString: string,
  options: { expectedCount?: number; expectedHash?: string; dryRun?: boolean } = {},
) {
  const validPath = await validatePath(filePath);
  const engine = await getFileEngine();
  return engine.edit(validPath, {
    oldString,
    newString,
    expectedCount: options.expectedCount ?? 1,
    expectedHash: options.expectedHash,
    dryRun: options.dryRun,
  });
}

const SAFE_READ_ERROR_MESSAGES = {
  EMPTY_ALLOWLIST:
    'Access denied: allowedDirectories is empty. Commander requires explicit directory allowlisting (fail-closed).',
  OUTSIDE_ALLOWLIST_CANONICAL:
    'Access denied: path outside allowedDirectories after canonicalization',
  OUTSIDE_ALLOWLIST: 'Access denied: path outside allowedDirectories',
  PATH_VALIDATION_FAILED: 'Path validation failed',
  BINARY_FILE: 'Binary files cannot be read as text in mcp-compat',
  NOT_FOUND: 'File not found',
  PERMISSION_DENIED: 'Permission denied',
  IS_DIRECTORY: 'Path is a directory',
  TIMED_OUT: 'File read timed out',
  GENERIC: 'Failed to read file',
} as const;

function sanitizeReadFileError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return SAFE_READ_ERROR_MESSAGES.NOT_FOUND;
    if (code === 'EACCES' || code === 'EPERM') return SAFE_READ_ERROR_MESSAGES.PERMISSION_DENIED;
    if (code === 'EISDIR') return SAFE_READ_ERROR_MESSAGES.IS_DIRECTORY;
    if (code === 'ETIMEDOUT') return SAFE_READ_ERROR_MESSAGES.TIMED_OUT;

    const message = error.message;
    if (message.startsWith('Access denied: allowedDirectories is empty')) {
      return SAFE_READ_ERROR_MESSAGES.EMPTY_ALLOWLIST;
    }
    if (message.startsWith('Access denied: path outside allowedDirectories after canonicalization')) {
      return SAFE_READ_ERROR_MESSAGES.OUTSIDE_ALLOWLIST_CANONICAL;
    }
    if (message.startsWith('Access denied: path outside allowedDirectories')) {
      return SAFE_READ_ERROR_MESSAGES.OUTSIDE_ALLOWLIST;
    }
    if (message.startsWith('Path validation failed')) {
      return SAFE_READ_ERROR_MESSAGES.PATH_VALIDATION_FAILED;
    }
    if (message === SAFE_READ_ERROR_MESSAGES.BINARY_FILE) {
      return SAFE_READ_ERROR_MESSAGES.BINARY_FILE;
    }
  }
  return SAFE_READ_ERROR_MESSAGES.GENERIC;
}

export async function readMultipleFiles(paths: string[]): Promise<MultiFileResult[]> {
  if (paths.length === 0) {
    return [];
  }
  const ctx = await createValidationContext();
  const out: MultiFileResult[] = new Array(paths.length);
  const workerCount = Math.min(READ_MULTIPLE_FILES_CONCURRENCY, paths.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < paths.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      const p = paths[currentIndex];
      try {
        const text = await readFileWithContext(p, ctx);
        out[currentIndex] = { path: p, content: text };
      } catch (error) {
        out[currentIndex] = {
          path: p,
          error: sanitizeReadFileError(error),
        };
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return out;
}

export async function createDirectory(dirPath: string): Promise<void> {
  const validPath = await validatePath(dirPath);
  await fs.mkdir(validPath, { recursive: true });
}

export async function listDirectory(dirPath: string, depth = 2): Promise<string[]> {
  const ctx = await createValidationContext();
  const validPath = await validatePathWithContext(dirPath, ctx);
  const results: string[] = [];

  async function walk(current: string, remaining: number, prefix: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(current, ent.name);
      if (ent.isSymbolicLink()) {
        await validatePathWithContext(full, ctx);
      }
      const line = `${prefix}${ent.name}${ent.isDirectory() ? '/' : ''}`;
      results.push(line);
      if (ent.isDirectory() && remaining > 0) {
        await walk(full, remaining - 1, `${prefix}  `);
      }
    }
  }

  await walk(validPath, depth, '');
  return results;
}

export async function moveFile(sourcePath: string, destinationPath: string): Promise<void> {
  const validSourcePath = await validatePath(sourcePath);
  const validDestPath = await validatePath(destinationPath);
  await fs.rename(validSourcePath, validDestPath);
}

export async function searchFiles(rootPath: string, pattern: string): Promise<string[]> {
  const { searchManager } = await import('../search-manager.js');
  const result = await searchManager.startSearch({
    rootPath,
    pattern,
    searchType: 'files',
    ignoreCase: true,
    maxResults: 5000,
    earlyTermination: true,
  });

  if (result.isError) {
    throw new Error('error' in result && result.error ? result.error : 'native search failed');
  }

  const sessionId = result.sessionId;
  let allResults: string[] = result.results.filter((r) => r.type === 'file').map((r) => r.file);
  let isComplete = result.isComplete;
  const start = Date.now();

  while (!isComplete) {
    await new Promise((r) => setTimeout(r, 50));
    const chunk = searchManager.readSearchResults(sessionId);
    isComplete = chunk.isComplete;
    for (const searchResult of chunk.results) {
      if (searchResult.type === 'file') allResults.push(searchResult.file);
    }
    if (Date.now() - start > 30_000) {
      searchManager.terminateSearch(sessionId);
      break;
    }
  }

  return allResults;
}

export async function getFileInfo(filePath: string): Promise<Record<string, unknown>> {
  const validPath = await validatePath(filePath);
  const stats = await fs.stat(validPath);
  const binary = stats.isFile() ? await isBinaryFile(validPath) : false;
  return {
    size: stats.size,
    created: stats.birthtime,
    modified: stats.mtime,
    accessed: stats.atime,
    isDirectory: stats.isDirectory(),
    isFile: stats.isFile(),
    permissions: stats.mode.toString(8).slice(-3),
    isBinary: binary,
  };
}
