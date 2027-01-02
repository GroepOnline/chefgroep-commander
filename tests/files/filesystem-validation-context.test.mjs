import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import {
  configManager,
  getGetConfigCalls,
  resetGetConfigCalls,
  setTestConfig,
} from './filesystem-runtime-config-stub.mjs';

register('./filesystem-runtime-loader.mjs', import.meta.url);
const {
  listDirectory,
  readMultipleFiles,
  resetFileEngineForTests,
  validatePath,
} = await import('../../packages/mcp-compat/src/tools/filesystem.ts');

async function withTempRoots(fn) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-fs-ctx-'));
  try {
    await fn(base);
  } finally {
    resetFileEngineForTests();
    setTestConfig({ allowedDirectories: [], fileReadLineLimit: 1000 });
    await fs.rm(base, { recursive: true, force: true });
  }
}

async function countRealpathCalls(fn) {
  const originalRealpath = fs.realpath;
  let calls = 0;
  fs.realpath = async function realpath(...args) {
    calls += 1;
    return originalRealpath.apply(this, args);
  };
  try {
    const result = await fn();
    return { result, calls };
  } finally {
    fs.realpath = originalRealpath;
  }
}

test('listDirectory preserves nested output lines, indentation, and valid internal symlinks', async () => {
  await withTempRoots(async (base) => {
    const root = path.join(base, 'workspace');
    const nested = path.join(root, 'nested');
    const deep = path.join(nested, 'deep');
    await fs.mkdir(deep, { recursive: true });
    await fs.writeFile(path.join(root, 'alpha.txt'), 'alpha\n');
    await fs.writeFile(path.join(nested, 'beta.txt'), 'beta\n');
    await fs.writeFile(path.join(deep, 'gamma.txt'), 'gamma\n');
    await fs.symlink(path.join(root, 'alpha.txt'), path.join(nested, 'link-to-alpha.txt'));

    setTestConfig({ allowedDirectories: [root], fileReadLineLimit: 1000 });
    resetGetConfigCalls();

    const { result, calls } = await countRealpathCalls(() => listDirectory(root, 2));

    assert.equal(getGetConfigCalls(), 1);
    // 1 allowed root + 1 dirPath + 1 internal symlink = 3 realpath calls
    assert.equal(calls, 3);
    assert.ok(result.includes('alpha.txt'));
    assert.ok(result.includes('nested/'));
    assert.ok(result.includes('  beta.txt'));
    assert.ok(result.includes('  link-to-alpha.txt'));
    assert.ok(result.includes('  deep/'));
    assert.ok(result.includes('    gamma.txt'));

    // Verify indentation hierarchy: children of nested/ appear right after nested/
    const nestedIdx = result.indexOf('nested/');
    const deepIdx = result.indexOf('  deep/');
    const gammaIdx = result.indexOf('    gamma.txt');
    assert.ok(nestedIdx >= 0 && deepIdx > nestedIdx && gammaIdx === deepIdx + 1);
  });
});

test('listDirectory rejects file and directory symlinks escaping allowedDirectories', async () => {
  await withTempRoots(async (base) => {
    const allowed = path.join(base, 'allowed');
    const outside = path.join(base, 'outside');
    await fs.mkdir(allowed, { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    const secretFile = path.join(outside, 'secret.txt');
    await fs.writeFile(secretFile, 'top-secret\n');

    const escapingFileLink = path.join(allowed, 'escape-file.txt');
    await fs.symlink(secretFile, escapingFileLink);

    setTestConfig({ allowedDirectories: [allowed], fileReadLineLimit: 1000 });

    await assert.rejects(
      () => listDirectory(allowed, 2),
      /Access denied: path outside allowedDirectories after canonicalization/,
    );

    await fs.unlink(escapingFileLink);
    const escapingDirLink = path.join(allowed, 'escape-dir');
    await fs.symlink(outside, escapingDirLink);

    await assert.rejects(
      () => listDirectory(allowed, 2),
      /Access denied: path outside allowedDirectories after canonicalization/,
    );
  });
});

test('listDirectory rejects root dirPath symlink pointing outside allowedDirectories', async () => {
  await withTempRoots(async (base) => {
    const allowed = path.join(base, 'allowed');
    const outside = path.join(base, 'outside');
    await fs.mkdir(allowed, { recursive: true });
    await fs.mkdir(outside, { recursive: true });
    const rootEscape = path.join(allowed, 'escape-root');
    await fs.symlink(outside, rootEscape);

    setTestConfig({ allowedDirectories: [allowed], fileReadLineLimit: 1000 });

    await assert.rejects(
      () => listDirectory(rootEscape, 1),
      /Access denied: path outside allowedDirectories after canonicalization/,
    );
  });
});

test('empty allowedDirectories and "/" without allowRoot fail closed', async () => {
  await withTempRoots(async (base) => {
    const workspace = path.join(base, 'workspace');
    await fs.mkdir(workspace, { recursive: true });
    const filePath = path.join(workspace, 'note.txt');
    await fs.writeFile(filePath, 'hello\n');

    setTestConfig({ allowedDirectories: [], fileReadLineLimit: 1000 });

    await assert.rejects(
      () => validatePath(filePath),
      /Access denied: allowedDirectories is empty/,
    );
    await assert.rejects(
      () => listDirectory(workspace),
      /Access denied: allowedDirectories is empty/,
    );

    const emptyResults = await readMultipleFiles([filePath]);
    assert.equal(emptyResults.length, 1);
    assert.match(emptyResults[0].error ?? '', /Access denied: allowedDirectories is empty/);

    setTestConfig({ allowedDirectories: ['/'], fileReadLineLimit: 1000 });

    await assert.rejects(
      () => validatePath(filePath),
      /Access denied: path outside allowedDirectories/,
    );
    await assert.rejects(
      () => listDirectory(workspace),
      /Access denied: path outside allowedDirectories/,
    );
  });
});

test('readMultipleFiles preserves order, isolates errors, rejects escaping symlinks, and bounds concurrency to 8', async () => {
  await withTempRoots(async (base) => {
    const allowed = path.join(base, 'allowed');
    const outside = path.join(base, 'outside');
    await fs.mkdir(allowed, { recursive: true });
    await fs.mkdir(outside, { recursive: true });

    const secret = path.join(outside, 'secret.txt');
    await fs.writeFile(secret, 'secret\n');
    const escapingLink = path.join(allowed, 'escape.txt');
    await fs.symlink(secret, escapingLink);

    const files = [];
    for (let i = 0; i < 20; i += 1) {
      const fp = path.join(allowed, `file-${String(i).padStart(2, '0')}.txt`);
      await fs.writeFile(fp, `content-${i}\nline-2\nline-3\n`);
      files.push(fp);
    }

    const requested = [
      files[0],
      escapingLink,
      path.join(outside, 'direct-outside.txt'),
      ...files.slice(1, 10),
      path.join(allowed, 'does-not-exist.txt'),
      ...files.slice(10),
    ];

    setTestConfig({ allowedDirectories: [allowed], fileReadLineLimit: 2 });
    resetGetConfigCalls();

    const originalReadFile = fs.readFile;
    let inFlight = 0;
    let maxInFlight = 0;
    fs.readFile = async function readFile(...args) {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 4));
      try {
        return await originalReadFile.apply(this, args);
      } finally {
        inFlight -= 1;
      }
    };

    let results;
    try {
      results = await readMultipleFiles(requested);
    } finally {
      fs.readFile = originalReadFile;
    }

    assert.equal(getGetConfigCalls(), 1);
    assert.ok(maxInFlight > 1, `expected parallel reads, saw maxInFlight=${maxInFlight}`);
    assert.ok(maxInFlight <= 8, `expected concurrency <= 8, saw maxInFlight=${maxInFlight}`);
    assert.equal(results.length, requested.length);
    assert.deepEqual(
      results.map((r) => r.path),
      requested,
    );
    assert.equal(results[0].content, 'content-0\nline-2');
    assert.match(
      results[1].error ?? '',
      /Access denied: path outside allowedDirectories after canonicalization/,
    );
    assert.match(results[2].error ?? '', /Access denied: path outside allowedDirectories/);
    assert.equal(results[3].content, 'content-1\nline-2');
    assert.equal(results[12].error, 'File not found');
    assert.equal(results[results.length - 1].content, 'content-19\nline-2');
  });
});

test('readMultipleFiles sanitizes OS/filesystem errors and omits internal paths while preserving policy/binary categories', async () => {
  await withTempRoots(async (base) => {
    const allowed = path.join(base, 'allowed');
    const outside = path.join(base, 'outside');
    const subDir = path.join(allowed, 'nested-dir');
    await fs.mkdir(subDir, { recursive: true });
    await fs.mkdir(outside, { recursive: true });

    const binaryPath = path.join(allowed, 'blob.bin');
    await fs.writeFile(binaryPath, Buffer.from([0, 1, 2, 3]));
    const missingPath = path.join(allowed, 'missing-secret-name.txt');
    const outsidePath = path.join(outside, 'private.txt');
    await fs.writeFile(outsidePath, 'private\n');
    const escapingLink = path.join(allowed, 'escape.txt');
    await fs.symlink(outsidePath, escapingLink);
    const unexpectedErrPath = path.join(allowed, 'unexpected-err.txt');
    await fs.writeFile(unexpectedErrPath, 'ok\n');

    setTestConfig({ allowedDirectories: [allowed], fileReadLineLimit: 1000 });

    const originalReadFile = fs.readFile;
    fs.readFile = async function readFile(target, ...rest) {
      if (typeof target === 'string' && target.endsWith('unexpected-err.txt')) {
        throw new Error(`EIO: internal kernel detail at ${target}`);
      }
      return originalReadFile.call(this, target, ...rest);
    };

    let results;
    try {
      results = await readMultipleFiles([
        missingPath,
        subDir,
        binaryPath,
        outsidePath,
        escapingLink,
        unexpectedErrPath,
      ]);
    } finally {
      fs.readFile = originalReadFile;
    }

    assert.equal(results[0].error, 'File not found');
    assert.equal(results[1].error, 'Path is a directory');
    assert.equal(results[2].error, 'Binary files cannot be read as text in mcp-compat');
    assert.equal(results[3].error, 'Access denied: path outside allowedDirectories');
    assert.equal(
      results[4].error,
      'Access denied: path outside allowedDirectories after canonicalization',
    );
    assert.equal(results[5].error, 'Failed to read file');

    for (const item of results) {
      assert.ok(item.error, 'expected sanitized error message');
      assert.ok(!item.error.includes(base), `error leaked internal path: ${item.error}`);
      assert.ok(!item.error.includes('ENOENT'), `error leaked raw OS code: ${item.error}`);
      assert.ok(!item.error.includes('EISDIR'), `error leaked raw OS code: ${item.error}`);
      assert.ok(!item.error.includes('EIO'), `error leaked raw OS detail: ${item.error}`);
    }
  });
});

test('config updates via configManager.setValue take effect immediately across requests', async () => {
  await withTempRoots(async (base) => {
    const rootA = path.join(base, 'root-a');
    const rootB = path.join(base, 'root-b');
    await fs.mkdir(rootA, { recursive: true });
    await fs.mkdir(rootB, { recursive: true });
    const fileB = path.join(rootB, 'b.txt');
    await fs.writeFile(fileB, 'from-b\n');

    setTestConfig({ allowedDirectories: [rootA], fileReadLineLimit: 1000 });
    const denied = await readMultipleFiles([fileB]);
    assert.match(denied[0].error ?? '', /Access denied: path outside allowedDirectories/);

    await configManager.setValue('allowedDirectories', [rootA, rootB]);
    const allowed = await readMultipleFiles([fileB]);
    assert.equal(allowed[0].error, undefined);
    assert.equal(allowed[0].content, 'from-b\n');
  });
});

test('benchmark: listDirectory on 1,010 entries across 5 roots uses O(M + symlinks) realpath calls', async () => {
  await withTempRoots(async (base) => {
    const roots = [];
    for (let i = 0; i < 5; i += 1) {
      const dir = path.join(base, `root-${i}`);
      await fs.mkdir(dir, { recursive: true });
      roots.push(dir);
    }

    const primary = roots[0];
    // 10 subdirectories x 100 files each = 1,000 files + 10 dirs = 1,010 entries
    for (let d = 0; d < 10; d += 1) {
      const sub = path.join(primary, `dir-${String(d).padStart(2, '0')}`);
      await fs.mkdir(sub, { recursive: true });
      await Promise.all(
        Array.from({ length: 100 }, (_, f) =>
          fs.writeFile(path.join(sub, `file-${String(f).padStart(3, '0')}.txt`), 'x\n'),
        ),
      );
    }

    setTestConfig({ allowedDirectories: roots, fileReadLineLimit: 1000 });
    resetGetConfigCalls();

    const start = performance.now();
    const { result, calls } = await countRealpathCalls(() => listDirectory(primary, 2));
    const elapsedMs = performance.now() - start;

    assert.equal(result.length, 1010);
    assert.equal(getGetConfigCalls(), 1);
    // 5 allowed roots + 1 dirPath = 6 realpath calls (vs 6,066 before)
    assert.equal(calls, 6);
    assert.ok(elapsedMs < 150, `listDirectory took too long: ${elapsedMs.toFixed(2)} ms`);

    // Add 2 valid internal symlinks -> realpath count increases by exactly 2 (O(M + symlinks))
    await fs.symlink(
      path.join(primary, 'dir-00', 'file-000.txt'),
      path.join(primary, 'internal-link-1.txt'),
    );
    await fs.symlink(
      path.join(primary, 'dir-01', 'file-001.txt'),
      path.join(primary, 'internal-link-2.txt'),
    );

    const withSymlinks = await countRealpathCalls(() => listDirectory(primary, 2));
    assert.equal(withSymlinks.result.length, 1012);
    assert.equal(withSymlinks.calls, 8);
  });
});

test('benchmark: readMultipleFiles on 50 files across 5 roots uses O(N + M) realpath calls', async () => {
  await withTempRoots(async (base) => {
    const roots = [];
    for (let i = 0; i < 5; i += 1) {
      const dir = path.join(base, `root-${i}`);
      await fs.mkdir(dir, { recursive: true });
      roots.push(dir);
    }

    const filePaths = [];
    for (let i = 0; i < 50; i += 1) {
      const fp = path.join(roots[i % roots.length], `doc-${String(i).padStart(2, '0')}.txt`);
      await fs.writeFile(fp, `payload-${i}\n`);
      filePaths.push(fp);
    }

    setTestConfig({ allowedDirectories: roots, fileReadLineLimit: 1000 });
    resetGetConfigCalls();

    const start = performance.now();
    const { result, calls } = await countRealpathCalls(() => readMultipleFiles(filePaths));
    const elapsedMs = performance.now() - start;

    assert.equal(result.length, 50);
    assert.equal(getGetConfigCalls(), 1);
    // 5 allowed roots + 50 files = 55 realpath calls (vs 300 before)
    assert.equal(calls, 55);
    assert.ok(elapsedMs < 150, `readMultipleFiles took too long: ${elapsedMs.toFixed(2)} ms`);
    for (let i = 0; i < 50; i += 1) {
      assert.equal(result[i].path, filePaths[i]);
      assert.equal(result[i].content, `payload-${i}\n`);
      assert.equal(result[i].error, undefined);
    }
  });
});
