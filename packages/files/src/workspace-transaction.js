import fsp from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { hashBuffer } from './hash.js';
import { readTextIfExists } from './atomic-write.js';
import { runGit } from './workspace-guard.js';

const MAX_READ_BYTES = 1024 * 1024;
const MAX_LIST_ENTRIES = 1000;
const MAX_SEARCH_RESULTS = 500;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const SEARCH_CONCURRENCY = 24;
const MAX_SNAPSHOT_FILES = 100;

export class WorkspaceTransactionError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'WorkspaceTransactionError';
    this.code = code;
  }
}

function boundedInt(value, fallback, max, name) {
  const n = value == null ? fallback : Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > max) {
    throw new WorkspaceTransactionError(
      `${name} must be between 1 and ${max}`,
      'WORKSPACE_INVALID'
    );
  }
  return n;
}
function insideRoot(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function relativeName(root, target) {
  return path.relative(root, target) || '.';
}

function touchesGitPath(root, candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    const abs = path.resolve(root, candidate);
    const rel = path.relative(root, abs);
    if (
      rel === '.git' ||
      rel.split(path.sep).some((segment) => segment.toLowerCase() === '.git')
    ) {
      return true;
    }
  }
  return false;
}

async function resolveSafe(root, input = '.', { kind = 'any', allowMissingFinal = false } = {}) {
  if (typeof input !== 'string' || !input || path.isAbsolute(input)) {
    throw new WorkspaceTransactionError(
      'workspace path must be a non-empty relative path',
      'WORKSPACE_INVALID_PATH'
    );
  }
  const target = path.resolve(root, input);
  if (!insideRoot(root, target))
    throw new WorkspaceTransactionError('workspace path escapes root', 'WORKSPACE_PATH_ESCAPE');
  const parts = path.relative(root, target).split(path.sep).filter(Boolean);
  if (parts.length === 0) {
    // The root itself still gets an lstat: kind must hold ('.' as a file is an
    // EISDIR edge) and a root swapped for a symlink stays forbidden.
    const stat = await fsp.lstat(root);
    if (stat.isSymbolicLink()) {
      throw new WorkspaceTransactionError(
        'workspace symlink traversal is forbidden',
        'WORKSPACE_SYMLINK_FORBIDDEN'
      );
    }
    if (kind === 'file' && !stat.isFile()) {
      throw new WorkspaceTransactionError('workspace path is not a file', 'WORKSPACE_INVALID_PATH');
    }
    if (kind === 'dir' && !stat.isDirectory()) {
      throw new WorkspaceTransactionError(
        'workspace path is not a directory',
        'WORKSPACE_INVALID_PATH'
      );
    }
    return target;
  }
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    let stat;
    try {
      stat = await fsp.lstat(current);
    } catch (err) {
      if (err?.code === 'ENOENT' && allowMissingFinal && i === parts.length - 1) return target;
      throw err;
    }
    if (stat.isSymbolicLink())
      throw new WorkspaceTransactionError(
        'workspace symlink traversal is forbidden',
        'WORKSPACE_SYMLINK_FORBIDDEN'
      );
    if (i < parts.length - 1 && !stat.isDirectory())
      throw new WorkspaceTransactionError(
        'workspace parent is not a directory',
        'WORKSPACE_INVALID_PATH'
      );
    if (i === parts.length - 1) {
      if (kind === 'file' && !stat.isFile())
        throw new WorkspaceTransactionError(
          'workspace path is not a file',
          'WORKSPACE_INVALID_PATH'
        );
      if (kind === 'dir' && !stat.isDirectory())
        throw new WorkspaceTransactionError(
          'workspace path is not a directory',
          'WORKSPACE_INVALID_PATH'
        );
    }
  }
  return target;
}

// Path policy is checked before opening. Parent directories must remain trusted
// and stable: a no-follow leaf open is not atomic traversal of the whole path.
async function readSearchFile(file, sharedBuffer = null) {
  const flags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
  let handle;
  try {
    handle = await fsp.open(file, flags);
  } catch (error) {
    if (error?.code === 'ELOOP') return null;
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) return null;
    const buffer = sharedBuffer ?? Buffer.alloc(MAX_SEARCH_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > MAX_SEARCH_FILE_BYTES ? null : buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

function scanBufferLines(buf, { rel, needle, ignoreCase, limit }) {
  if (buf === null || buf.includes(0)) return [];
  const text = buf.toString('utf8');
  if (!(ignoreCase ? text.toLowerCase() : text).includes(needle)) return [];
  const lines = text.split('\n');
  const fileMatches = [];
  for (let i = 0; i < lines.length && fileMatches.length < limit; i += 1) {
    const haystack = ignoreCase ? lines[i].toLowerCase() : lines[i];
    if (haystack.includes(needle)) {
      fileMatches.push({ path: rel, line: i + 1, text: lines[i].slice(0, 1000) });
    }
  }
  return fileMatches;
}

async function searchCandidate({
  root,
  rel,
  files,
  getBuffer,
  needle,
  ignoreCase,
  limit,
}) {
  let abs;
  try {
    abs = await resolveSafe(root, rel, { kind: 'file' });
  } catch (err) {
    if (err instanceof WorkspaceTransactionError && err.code === 'WORKSPACE_SYMLINK_FORBIDDEN') {
      return [];
    }
    throw err;
  }
  files.resolve(abs, 'read');
  const buf = await readSearchFile(abs, getBuffer());
  return scanBufferLines(buf, { rel, needle, ignoreCase, limit });
}

async function trackedCandidates(root) {
  const result = await runGit(
    root,
    ['ls-files', '-co', '--exclude-standard', '-z'],
    { encoding: null }
  );
  if (result.error || result.status !== 0)
    throw new WorkspaceTransactionError('git file inventory failed', 'WORKSPACE_GIT_FAILED');
  return result.stdout.toString('utf8').split('\0').filter(Boolean).sort();
}

function sanitizeMutation(root, result) {
  if (!result || typeof result !== 'object') return result;
  const out = { ...result };
  if (typeof out.path === 'string' && insideRoot(root, path.resolve(out.path))) {
    const abs = path.resolve(out.path);
    const rel = relativeName(root, abs);
    out.path = rel;
    if (typeof out.diff === 'string') out.diff = out.diff.split(abs).join(rel);
  }
  if (Array.isArray(out.files_changed)) {
    out.files_changed = out.files_changed.map((item) => ({
      ...item,
      path:
        typeof item.path === 'string' && insideRoot(root, path.resolve(item.path))
          ? relativeName(root, path.resolve(item.path))
          : item.path,
    }));
  }
  if (Array.isArray(out.mutations))
    out.mutations = out.mutations.map((item) => sanitizeMutation(root, item));
  return out;
}

export class WorkspaceTransactionEngine {
  constructor({ fileEngine, workspaceGuard } = {}) {
    if (!fileEngine)
      throw new WorkspaceTransactionError(
        'fileEngine is required',
        'WORKSPACE_MUTATION_UNAVAILABLE'
      );
    if (!workspaceGuard)
      throw new WorkspaceTransactionError(
        'workspaceGuard is required',
        'WORKSPACE_MUTATION_UNAVAILABLE'
      );
    this.files = fileEngine;
    this.guard = workspaceGuard;
  }

  async read({ root, path: filePath, max_bytes } = {}) {
    const workspace = await this.guard.identify(root);
    const maxBytes = boundedInt(max_bytes, 64 * 1024, MAX_READ_BYTES, 'max_bytes');
    const abs = await resolveSafe(workspace.root, filePath, { kind: 'file' });
    this.files.resolve(abs, 'read');
    const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    const handle = await fsp.open(abs, openFlags);
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw new WorkspaceTransactionError('workspace path is not a file', 'WORKSPACE_INVALID_PATH');
      }
      const buf = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      const full = buf.subarray(0, bytesRead);
      if (full.includes(0))
        throw new WorkspaceTransactionError(
          'binary workspace reads are unsupported',
          'WORKSPACE_BINARY_UNSUPPORTED'
        );
      const visible = full.subarray(0, Math.min(bytesRead, maxBytes));
      return {
        workspace,
        path: relativeName(workspace.root, abs),
        content: visible.toString('utf8'),
        bytes: visible.length,
        truncated: bytesRead > maxBytes,
        window_sha256: hashBuffer(visible),
      };
    } finally {
      await handle.close();
    }
  }

  async list({ root, path: dirPath = '.', max_entries } = {}) {
    const workspace = await this.guard.identify(root);
    const maxEntries = boundedInt(max_entries, 200, MAX_LIST_ENTRIES, 'max_entries');
    const abs = await resolveSafe(workspace.root, dirPath, { kind: 'dir' });
    this.files.resolve(abs, 'read');
    const dirents = (await fsp.readdir(abs, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    const entries = dirents.slice(0, maxEntries).map((entry) => ({
      name: entry.name,
      type: entry.isDirectory()
        ? 'directory'
        : entry.isFile()
          ? 'file'
          : entry.isSymbolicLink()
            ? 'symlink'
            : 'other',
    }));
    return {
      workspace,
      path: relativeName(workspace.root, abs),
      entries,
      truncated: dirents.length > entries.length,
    };
  }
  async search({ root, query, ignore_case = false, max_results } = {}) {
    const workspace = await this.guard.identify(root);
    if (typeof query !== 'string' || !query || query.length > 500) {
      throw new WorkspaceTransactionError('query must be 1..500 characters', 'WORKSPACE_INVALID');
    }
    const maxResults = boundedInt(max_results, 100, MAX_SEARCH_RESULTS, 'max_results');
    const needle = ignore_case ? query.toLowerCase() : query;
    const candidates = await trackedCandidates(workspace.root);
    if (candidates.length === 0) {
      return { workspace, query, matches: [], truncated: false };
    }

    const limit = maxResults + 1;
    const results = new Array(candidates.length);
    const matches = [];
    let nextIndex = 0;
    let committedPrefix = 0;
    let firstErrorIdx = candidates.length;
    let stop = false;
    let fatalError = null;

    const drainPrefix = () => {
      while (committedPrefix < candidates.length && results[committedPrefix] !== undefined) {
        const entry = results[committedPrefix];
        results[committedPrefix] = undefined;
        committedPrefix += 1;
        if (entry.error) {
          if (matches.length <= maxResults) {
            fatalError = entry.error;
            stop = true;
          }
          return;
        }
        for (const match of entry.matches) {
          matches.push(match);
          if (matches.length > maxResults) {
            stop = true;
            return;
          }
        }
      }
    };

    const runWorker = async () => {
      let sharedBuffer = null;
      const getBuffer = () => {
        sharedBuffer ??= Buffer.alloc(MAX_SEARCH_FILE_BYTES + 1);
        return sharedBuffer;
      };
      while (!stop) {
        const idx = nextIndex;
        if (idx >= firstErrorIdx) break;
        nextIndex += 1;
        try {
          const fileMatches = await searchCandidate({
            root: workspace.root,
            rel: candidates[idx],
            files: this.files,
            getBuffer,
            needle,
            ignoreCase: ignore_case,
            limit,
          });
          results[idx] = { matches: fileMatches };
        } catch (err) {
          results[idx] = { error: err };
          if (idx < firstErrorIdx) firstErrorIdx = idx;
        }
        drainPrefix();
      }
    };

    const workerCount = Math.min(SEARCH_CONCURRENCY, candidates.length);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    drainPrefix();
    if (fatalError) throw fatalError;

    return {
      workspace,
      query,
      matches: matches.slice(0, maxResults),
      truncated: matches.length > maxResults,
    };
  }
  async _postMutationWorkspace(workspace, { dryRun, touchedPaths }) {
    if (dryRun) return workspace;
    if (
      touchesGitPath(workspace.root, touchedPaths) ||
      typeof this.guard.refreshStatus !== 'function'
    ) {
      return this.guard.identify(workspace.root);
    }
    return this.guard.refreshStatus(workspace);
  }

  async patch(input = {}) {
    const { workspace } = await this.guard.assertMutation(input);
    const abs = await resolveSafe(workspace.root, input.path, { kind: 'file' });
    const dryRun = input.dry_run === true;
    const result = await this.files.edit(abs, {
      oldString: input.old_string,
      newString: input.new_string,
      expectedCount: input.expected_count ?? 1,
      expectedHash: input.expected_hash,
      dryRun,
    });
    const touchedPaths = [
      abs,
      result?.path,
      ...(result?.files_changed || []).map((item) => item?.path),
    ];
    return {
      workspace: await this._postMutationWorkspace(workspace, { dryRun, touchedPaths }),
      mutation: sanitizeMutation(workspace.root, result),
    };
  }

  async snapshot(input = {}) {
    const { workspace } = await this.guard.assertMutation(input);
    if (
      !Array.isArray(input.paths) ||
      input.paths.length === 0 ||
      input.paths.length > MAX_SNAPSHOT_FILES
    ) {
      throw new WorkspaceTransactionError(
        `paths must contain 1..${MAX_SNAPSHOT_FILES} files`,
        'WORKSPACE_INVALID'
      );
    }
    const files = [];
    const relativePaths = [];
    for (const rel of input.paths) {
      const abs = await resolveSafe(workspace.root, rel, { kind: 'file' });
      this.files.resolve(abs, 'read');
      const current = await readTextIfExists(abs);
      files.push({
        path: abs,
        op: 'snapshot',
        existed: current.existed,
        preContent: current.content,
        postHash: current.hash,
      });
      relativePaths.push(relativeName(workspace.root, abs));
    }
    const record = await this.files.snapshots.create(files);
    return { workspace, snapshot_id: record.snapshot_id, paths: relativePaths };
  }

  async revert(input = {}) {
    const { workspace } = await this.guard.assertMutation(input);
    const snap = await this.files.snapshots.load(input.snapshot_id);
    for (const file of snap.files || []) {
      const abs = path.resolve(file.path);
      if (!insideRoot(workspace.root, abs)) {
        throw new WorkspaceTransactionError(
          'snapshot contains paths outside the claimed workspace',
          'WORKSPACE_SNAPSHOT_SCOPE'
        );
      }
      await resolveSafe(workspace.root, relativeName(workspace.root, abs), {
        allowMissingFinal: true,
      });
    }
    let expectedHashes = null;
    if (input.expected_hash != null) {
      if (typeof input.expected_hash !== 'string' || !/^[0-9a-f]{64}$/.test(input.expected_hash)) {
        throw new WorkspaceTransactionError(
          'expected_hash must be a lowercase sha256',
          'WORKSPACE_INVALID'
        );
      }
      if (!Array.isArray(snap.files) || snap.files.length !== 1) {
        throw new WorkspaceTransactionError(
          'expected_hash is supported only for single-file snapshots',
          'WORKSPACE_INVALID'
        );
      }
      expectedHashes = { [path.resolve(snap.files[0].path)]: input.expected_hash };
    }
    let paths;
    if (input.paths != null) {
      if (
        !Array.isArray(input.paths) ||
        input.paths.length === 0 ||
        input.paths.length > MAX_SNAPSHOT_FILES
      ) {
        throw new WorkspaceTransactionError(
          `paths must contain 1..${MAX_SNAPSHOT_FILES} files`,
          'WORKSPACE_INVALID'
        );
      }
      paths = [];
      for (const rel of input.paths) {
        paths.push(await resolveSafe(workspace.root, rel, { allowMissingFinal: true }));
      }
    }
    const dryRun = input.dry_run === true;
    const result = await this.files.revert(input.snapshot_id, {
      paths,
      expectedHashes,
      dryRun,
    });
    const targetPaths = paths ?? (snap.files || []).map((file) => path.resolve(file.path));
    const touchedPaths = [
      ...targetPaths,
      ...(result?.files_changed || []).map((item) => item?.path),
    ];
    return {
      workspace: await this._postMutationWorkspace(workspace, { dryRun, touchedPaths }),
      mutation: sanitizeMutation(workspace.root, result),
    };
  }
}
