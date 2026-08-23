import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { exactReplace, hashContent, readText, recursiveSearch, writeText } from './lib/files.mjs';

test('file write then read round-trip', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-files-'));
  const file = path.join(dir, 'a.txt');
  try {
    await writeText(file, 'alpha\n');
    const got = await readText(file);
    assert.equal(got.content, 'alpha\n');
    assert.equal(got.hash, hashContent('alpha\n'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('exact edit of a unique occurrence', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-edit-'));
  const file = path.join(dir, 'b.txt');
  try {
    await writeText(file, 'one two one\n');
    await exactReplace(file, 'two', 'THREE', { expectedCount: 1 });
    assert.equal((await readText(file)).content, 'one THREE one\n');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('unique occurrence edit fails when the needle is not unique', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-occ-'));
  const file = path.join(dir, 'c.txt');
  try {
    await writeText(file, 'x x\n');
    await assert.rejects(
      () => exactReplace(file, 'x', 'y', { expectedCount: 1 }),
      /occurrence count/,
    );
    assert.equal((await readText(file)).content, 'x x\n');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('stale writer fails instead of last-writer-wins', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-stale-'));
  const file = path.join(dir, 'd.txt');
  try {
    await writeText(file, 'v1');
    const first = await readText(file);
    await writeText(file, 'v2');
    await assert.rejects(
      () => exactReplace(file, 'v1', 'v3', { expectedHash: first.hash, expectedCount: 1 }),
      /stale writer/,
    );
    assert.equal((await readText(file)).content, 'v2');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('recursive regex search stays under the path root', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-search-'));
  try {
    await fs.mkdir(path.join(dir, 'sub'));
    await writeText(path.join(dir, 'keep.txt'), 'needle-here');
    await writeText(path.join(dir, 'sub', 'nested.txt'), 'needle-here');
    await writeText(path.join(dir, 'other.txt'), 'nothing');
    const hits = await recursiveSearch(dir, /needle-here/);
    assert.equal(hits.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
