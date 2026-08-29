import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { searchInProcess } from '../../packages/jobs/src/node-search-fallback.js';

async function fixture() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-search-fallback-'));
  await fs.writeFile(path.join(cwd, 'z.txt'), 'needle in z\n');
  await fs.writeFile(path.join(cwd, 'm.txt'), 'needle in m\n');
  await fs.writeFile(path.join(cwd, 'a.txt'), 'needle in a\n');
  return cwd;
}

test('fallback maxResults truncation is deterministic after sorting dirents by name', async () => {
  const cwd = await fixture();
  try {
    const first = await searchInProcess({
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 2,
    });
    const second = await searchInProcess({
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 2,
    });
    assert.equal(first.truncated, true);
    assert.equal(first.timedOut, false);
    assert.equal(first.results.length, 2);
    assert.deepEqual(
      first.results.map((hit) => path.basename(hit.file)),
      ['a.txt', 'm.txt'],
    );
    assert.deepEqual(second.results, first.results);
    assert.equal(second.truncated, first.truncated);
    assert.equal(second.timedOut, first.timedOut);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('empty content pattern fails closed on the Node fallback', async () => {
  const cwd = await fixture();
  try {
    await assert.rejects(
      () => searchInProcess({ rootPath: cwd, pattern: '', searchType: 'content' }),
      /invalid input: empty search pattern/,
    );
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('fallback skips symlinks and non-native traversal aliases', async () => {
  const cwd = await fixture();
  try {
    await fs.symlink(path.join(cwd, 'a.txt'), path.join(cwd, 'alias.txt'));
    const out = await searchInProcess({
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 20,
    });
    assert.equal(out.results.some((hit) => path.basename(hit.file) === 'alias.txt'), false);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('fallback matches Rust lines semantics for a final newline', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-search-lines-'));
  try {
    await fs.writeFile(path.join(cwd, 'line.txt'), 'not-empty\n');
    const out = await searchInProcess({
      rootPath: cwd, pattern: '^$', searchType: 'content', maxResults: 20,
    });
    assert.equal(out.results.length, 0);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('fallback clamps maxResults=0 to the native minimum of one', async () => {
  const cwd = await fixture();
  try {
    const out = await searchInProcess({
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 0,
    });
    assert.equal(out.results.length, 1);
    assert.equal(out.truncated, true);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('timeout=0 fails closed immediately like native search', async () => {
  const cwd = await fixture();
  try {
    const out = await searchInProcess({
      rootPath: cwd, pattern: 'needle', searchType: 'content', timeout: 0, maxResults: 20,
    });
    assert.equal(out.results.length, 0);
    assert.equal(out.timedOut, true);
    assert.equal(out.truncated, false);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('fallback only reports truncation after finding a maxResults+1 match', async () => {
  const cwd = await fixture();
  try {
    const exact = await searchInProcess({
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 3,
    });
    assert.equal(exact.results.length, 3);
    assert.equal(exact.truncated, false);

    const overflow = await searchInProcess({
      rootPath: cwd, pattern: 'needle', searchType: 'content', maxResults: 2,
    });
    assert.equal(overflow.results.length, 2);
    assert.equal(overflow.truncated, true);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('fallback rejects unsupported or invalid regex instead of literal matching', async () => {
  const cwd = await fixture();
  try {
    await assert.rejects(
      () => searchInProcess({ rootPath: cwd, pattern: '[broken', searchType: 'content' }),
      /invalid search pattern/,
    );
    await assert.rejects(
      () => searchInProcess({ rootPath: cwd, pattern: '(?=needle)', searchType: 'content' }),
      /unsupported regex construct/,
    );
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('fallback rejects regex dialects whose JS and Rust meanings differ', async () => {
  const cwd = await fixture();
  try {
    for (const pattern of [
      '\\p{L}',
      '\\P{ASCII}',
      '[[:alpha:]]',
      '\\R',
      '\\K',
      '\\Qneedle\\E',
      '(?i:needle)',
      '(?P<name>needle)',
      '\\N{LATIN SMALL LETTER A}',
      '(?<=needle)',
      '(?<!needle)',
      '[[:^alpha:]]',
      '\\v',
    ]) {
      await assert.rejects(
        () => searchInProcess({ rootPath: cwd, pattern, searchType: 'content' }),
        /unsupported regex construct/,
        `expected ${pattern} to be rejected`,
      );
    }
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
