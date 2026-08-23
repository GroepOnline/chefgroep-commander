import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  AllowlistError,
  FileEngine,
  OccurrenceError,
  StaleHashError,
  hashContent,
} from '../../packages/files/src/index.js';
import { withEngine } from './helpers.mjs';

test('transactional write then read round-trip with files_changed and snapshot_id', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'a.txt');
    const result = await engine.write(file, 'alpha\n');
    assert.equal(result.applied, true);
    assert.ok(result.snapshot_id);
    assert.match(result.snapshot_id, /^snap_/);
    assert.equal(result.hash, hashContent('alpha\n'));
    assert.equal(result.files_changed.length, 1);
    assert.equal(result.files_changed[0].path, file);
    assert.equal(result.files_changed[0].op, 'create');
    assert.equal(result.files_changed[0].hash, result.hash);
    assert.equal(await fs.readFile(file, 'utf8'), 'alpha\n');
  });
});

test('unique occurrence edit succeeds; non-unique fails closed', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'b.txt');
    await engine.write(file, 'one two one\n');
    const ok = await engine.edit(file, { oldString: 'two', newString: 'THREE', expectedCount: 1 });
    assert.equal(ok.applied, true);
    assert.ok(ok.snapshot_id);
    assert.equal(await fs.readFile(file, 'utf8'), 'one THREE one\n');

    await engine.write(file, 'x x\n');
    await assert.rejects(
      () => engine.edit(file, { oldString: 'x', newString: 'y', expectedCount: 1 }),
      (err) => err instanceof OccurrenceError && /occurrence count/.test(err.message),
    );
    assert.equal(await fs.readFile(file, 'utf8'), 'x x\n');
  });
});

test('stale writer fails on expected_hash mismatch (no last-writer-wins)', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'd.txt');
    const first = await engine.write(file, 'v1');
    await engine.write(file, 'v2');
    await assert.rejects(
      () => engine.edit(file, {
        oldString: 'v1',
        newString: 'v3',
        expectedHash: first.hash,
        expectedCount: 1,
      }),
      (err) => err instanceof StaleHashError && /stale writer/.test(err.message),
    );
    assert.equal(await fs.readFile(file, 'utf8'), 'v2');
  });
});

test('dry-run returns a diff and does not write or snapshot', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'e.txt');
    await engine.write(file, 'hello world\n');
    const dry = await engine.write(file, 'hello moon\n', { dryRun: true });
    assert.equal(dry.applied, false);
    assert.equal(dry.snapshot_id, null);
    assert.match(dry.diff, /hello world/);
    assert.match(dry.diff, /hello moon/);
    assert.equal(await fs.readFile(file, 'utf8'), 'hello world\n');

    const editDry = await engine.edit(file, {
      oldString: 'world',
      newString: 'moon',
      expectedCount: 1,
      dryRun: true,
    });
    assert.equal(editDry.applied, false);
    assert.equal(editDry.snapshot_id, null);
    assert.equal(await fs.readFile(file, 'utf8'), 'hello world\n');
  });
});

test('empty allowedDirectories is fail-closed', async () => {
  await withEngine(async ({ snaps, home, work }) => {
    const engine = new FileEngine({
      allowedDirectories: [],
      snapshotDir: snaps,
      cwd: work,
      home,
    });
    await assert.rejects(
      () => engine.write(path.join(work, 'nope.txt'), 'x'),
      (err) => err instanceof AllowlistError && /allowedDirectories is empty/.test(err.message),
    );
  });
});

test('path outside allowedDirectories is denied', async () => {
  await withEngine(async ({ engine, root }) => {
    await assert.rejects(
      () => engine.write(path.join(root, 'outside.txt'), 'x'),
      AllowlistError,
    );
  });
});
