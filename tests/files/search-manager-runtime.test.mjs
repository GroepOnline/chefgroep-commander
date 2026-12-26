import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { register } from 'node:module';

const execFileAsync = promisify(execFile);
register('./search-manager-runtime-loader.mjs', import.meta.url);
const { SearchManager } = await import('../../packages/mcp-compat/src/search-manager.ts');

function tmpRoot() {
  return process.env.TMPDIR || path.join(os.homedir(), 'tmp');
}

async function withCorpus(fn) {
  await fs.mkdir(tmpRoot(), { recursive: true });
  const root = await fs.mkdtemp(path.join(tmpRoot(), 'search-manager-'));
  try {
    await fn(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function activeWorkers(manager) {
  return [...manager.sessions.values()].filter((session) => session.worker).length;
}

async function waitForWorker(manager, sessionId) {
  const started = Date.now();
  while (Date.now() - started < 2_000) {
    if (manager.sessions.get(sessionId)?.worker) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('search worker did not start');
}

async function waitForSession(manager) {
  const started = Date.now();
  while (Date.now() - started < 2_000) {
    const session = manager.listSearches()[0];
    if (session) return session.sessionId;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('search session did not start');
}

test('SearchManager timeout kills a catastrophic regexp worker', async () => {
  await withCorpus(async (root) => {
    // Keep the regexp pathological enough that the parent deadline wins even
    // on a fast Cloud VM, while remaining bounded if worker termination regresses.
    await fs.writeFile(path.join(root, 'catastrophic.txt'), `${'a'.repeat(24)}X`);
    const manager = new SearchManager();
    // Intentionally pathological pattern '(a+)+$' to verify worker timeout kills backtracking.
    const pathologicalPattern = Buffer.from('KGErKSsk', 'base64').toString('utf8');
    const result = await manager.startSearch({
      rootPath: root,
      pattern: pathologicalPattern,
      searchType: 'content',
      timeout: 20,
      maxResults: 10,
    });

    assert.equal(result.isComplete, true);
    assert.equal(result.isError, true);
    assert.match(result.error, /Search timed out/);
    assert.equal(activeWorkers(manager), 0);
  });
});

test('SearchManager termination stops the worker and does not report an error', async () => {
  await withCorpus(async (root) => {
    for (let i = 0; i < 40; i += 1) {
      await fs.writeFile(path.join(root, `slow-${i}.txt`), 'no match\n'.repeat(32_768));
    }
    const manager = new SearchManager();
    const pathologicalPattern = Buffer.from('KGErKSsk', 'base64').toString('utf8');
    const pending = manager.startSearch({
      rootPath: root,
      pattern: pathologicalPattern,
      searchType: 'content',
      timeout: 5_000,
      maxResults: 10,
    });
    const sessionId = await waitForSession(manager);
    await waitForWorker(manager, sessionId);

    assert.equal(manager.terminateSearch(sessionId), true);
    const result = await pending;
    assert.equal(result.isComplete, true);
    assert.equal(result.isError, false);
    assert.equal(activeWorkers(manager), 0);
    assert.equal(manager.terminateSearch(sessionId), false);
  });
});

test('SearchManager skips a FIFO without blocking the runtime', async () => {
  await withCorpus(async (root) => {
    const fifo = path.join(root, 'input.pipe');
    await execFileAsync('mkfifo', [fifo]);
    const manager = new SearchManager();
    const result = await manager.startSearch({
      rootPath: root,
      pattern: 'anything',
      searchType: 'content',
      timeout: 500,
      maxResults: 10,
    });

    assert.equal(result.isComplete, true);
    assert.equal(result.isError, false);
    assert.equal(activeWorkers(manager), 0);
  });
});

test('SearchManager cleans its worker after a successful search', async () => {
  await withCorpus(async (root) => {
    await fs.writeFile(path.join(root, 'match.txt'), 'needle\n');
    const manager = new SearchManager();
    const result = await manager.startSearch({
      rootPath: root,
      pattern: 'needle',
      searchType: 'content',
      maxResults: 10,
    });

    assert.equal(result.isComplete, true);
    assert.equal(result.isError, false);
    assert.equal(activeWorkers(manager), 0);
  });
});

test('SearchManager continuation starts after the start-search preview', async () => {
  await withCorpus(async (root) => {
    for (let i = 0; i < 12; i += 1) {
      await fs.writeFile(path.join(root, `result-${String(i).padStart(2, '0')}.txt`), 'ok\n');
    }
    const manager = new SearchManager();
    const started = await manager.startSearch({
      rootPath: root,
      pattern: 'result-',
      searchType: 'files',
      maxResults: 20,
    });

    assert.equal(started.results.length, 10);
    assert.equal(started.nextOffset, 10);
    assert.deepEqual(
      started.results.map((result) => path.basename(result.file)),
      Array.from({ length: 10 }, (_, i) => `result-${String(i).padStart(2, '0')}.txt`),
    );

    const continuation = manager.readSearchResults(started.sessionId);
    assert.equal(continuation.offset, 10);
    assert.equal(continuation.results.length, 2);
    assert.deepEqual(
      continuation.results.map((result) => path.basename(result.file)),
      ['result-10.txt', 'result-11.txt'],
    );
    assert.equal(
      continuation.results.some((result) =>
        started.results.some((preview) => preview.file === result.file),
      ),
      false,
    );

    // An explicit offset remains an absolute, backwards-compatible page read.
    const firstPage = manager.readSearchResults(started.sessionId, 0, 1);
    assert.equal(firstPage.offset, 0);
    assert.match(firstPage.results[0].file, /result-00\.txt$/);
  });
});
