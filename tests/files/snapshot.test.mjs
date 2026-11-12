import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { FileEngine, SnapshotPathError } from '../../packages/files/src/index.js';
import { withEngine } from './helpers.mjs';

test('content-addressed snapshot full revert restores pre-image', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'note.txt');
    await engine.write(file, 'before\n');
    const mutated = await engine.write(file, 'after\n');
    assert.ok(mutated.snapshot_id);
    assert.equal(await fs.readFile(file, 'utf8'), 'after\n');
    const reverted = await engine.revert(mutated.snapshot_id);
    assert.equal(reverted.applied, true);
    assert.ok(reverted.snapshot_id);
    assert.equal(await fs.readFile(file, 'utf8'), 'before\n');
  });
});

test('selective revert restores only named paths', async () => {
  await withEngine(async ({ engine, work }) => {
    const a = path.join(work, 'a.txt');
    const b = path.join(work, 'b.txt');
    await engine.write(a, 'A0');
    await engine.write(b, 'B0');
    const mutA = await engine.write(a, 'A1');
    const mutB = await engine.write(b, 'B1');
    assert.equal(await fs.readFile(a, 'utf8'), 'A1');
    assert.equal(await fs.readFile(b, 'utf8'), 'B1');
    await engine.revert(mutA.snapshot_id, { paths: [a] });
    assert.equal(await fs.readFile(a, 'utf8'), 'A0');
    assert.equal(await fs.readFile(b, 'utf8'), 'B1');
    await engine.revert(mutB.snapshot_id);
    assert.equal(await fs.readFile(b, 'utf8'), 'B0');
  });
});

test('explicit empty paths reverts nothing instead of everything', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'keep.txt');
    await engine.write(file, 'before\n');
    const mutated = await engine.write(file, 'after\n');
    const reverted = await engine.revert(mutated.snapshot_id, { paths: [] });
    assert.deepEqual(reverted.mutations, []);
    assert.equal(await fs.readFile(file, 'utf8'), 'after\n');
  });
});

test('creating a file then reverting deletes it', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'new.txt');
    const created = await engine.write(file, 'fresh\n');
    assert.equal(await fs.readFile(file, 'utf8'), 'fresh\n');
    await engine.revert(created.snapshot_id);
    await assert.rejects(() => fs.readFile(file, 'utf8'), { code: 'ENOENT' });
  });
});

test('snapshot dir under live Desktop Commander home state is refused', async () => {
  await withEngine(async ({ home, work }) => {
    const banned = path.join(home, '.claude-server-commander', 'snaps');
    await fs.mkdir(banned, { recursive: true });
    assert.throws(
      () => new FileEngine({
        allowedDirectories: [work],
        snapshotDir: banned,
        cwd: work,
        home,
      }),
      SnapshotPathError,
    );
  });
});
