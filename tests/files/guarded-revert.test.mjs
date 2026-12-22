import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { withEngine } from './helpers.mjs';

for (const seam of ['getBlob', 'create']) {
  test(`guarded revert preserves drift during snapshot ${seam}`, async () => {
    await withEngine(async ({ engine, work }) => {
      const file = path.join(work, 'note.txt');
      await engine.write(file, 'before');
      const mutation = await engine.write(file, 'after');
      const original = engine.snapshots[seam].bind(engine.snapshots);
      engine.snapshots[seam] = async (...args) => {
        await fs.writeFile(file, 'concurrent-change');
        return original(...args);
      };
      await assert.rejects(
        engine.revert(mutation.snapshot_id, { expectedHashes: { [file]: mutation.hash } }),
        { code: 'STALE_HASH' }
      );
      assert.equal(await fs.readFile(file, 'utf8'), 'concurrent-change');
    });
  });
}

for (const blob of [null, Buffer.from('corrupted')]) {
  test(`guarded revert refuses ${blob === null ? 'missing' : 'corrupt'} pre-image`, async () => {
    await withEngine(async ({ engine, work }) => {
      const file = path.join(work, 'note.txt');
      await engine.write(file, 'before');
      const mutation = await engine.write(file, 'after');
      engine.snapshots.getBlob = async () => blob;
      await assert.rejects(
        engine.revert(mutation.snapshot_id, {
          expectedHashes: { [file]: mutation.hash },
        }),
        /intact pre-image/
      );
      assert.equal(await fs.readFile(file, 'utf8'), 'after');
      assert.deepEqual(await fs.readdir(work), ['note.txt']);
    });
  });
}

test('publication race keeps new target and recoverable displaced inode', async (t) => {
  await withEngine(async ({ engine, work, snaps }) => {
    const file = path.join(work, 'note.txt');
    await engine.write(file, 'before');
    const mutation = await engine.write(file, 'after');
    const link = fs.link.bind(fs);
    t.mock.method(fs, 'link', async (source, target) => {
      if (source.endsWith('/replacement')) await fs.writeFile(target, 'publish-race');
      return link(source, target);
    });
    let failure;
    await assert.rejects(
      engine.revert(mutation.snapshot_id, {
        expectedHashes: { [file]: mutation.hash },
      }),
      (error) => {
        failure = error;
        return error.code === 'EEXIST';
      }
    );
    assert.equal(await fs.readFile(file, 'utf8'), 'publish-race');
    const intent = JSON.parse(await fs.readFile(failure.evidence.pre_image_ref, 'utf8'));
    assert.equal(await fs.readFile(intent.displaced, 'utf8'), 'after');
    assert.equal(await fs.readFile(intent.replacement, 'utf8'), 'before');
    const index = path.join(snaps, 'recovery', mutation.snapshot_id);
    const [entry] = await fs.readdir(index);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(index, entry), 'utf8')), intent);
  });
});

test('successful rollback retains an inode for writers holding an old fd', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'note.txt');
    await engine.write(file, 'before');
    const mutation = await engine.write(file, 'after');
    const writer = await fs.open(file, 'r+');
    let writerClosed = false;
    let reverted;
    try {
      reverted = await engine.revert(mutation.snapshot_id, {
        expectedHashes: { [file]: mutation.hash },
      });
      assert.equal(reverted.files_changed[0].hash, reverted.hash);
      assert.equal(reverted.changed, true);
      assert.equal(typeof reverted.diff, 'string');
      await writer.writeFile('late-fd-change');
      await writer.sync();
      await writer.close();
      writerClosed = true;
    } finally {
      if (!writerClosed) await writer.close();
    }
    const intent = JSON.parse(await fs.readFile(reverted.pre_image_ref, 'utf8'));
    assert.equal(await fs.readFile(intent.displaced, 'utf8'), 'late-fd-change');
    assert.equal(await fs.readFile(file, 'utf8'), 'before');
  });
});

test('intent and snapshot index are durable before displacement; failure preserves them', async (t) => {
  await withEngine(async ({ engine, work, snaps }) => {
    const file = path.join(work, 'note.txt');
    await engine.write(file, 'before');
    const mutation = await engine.write(file, 'after');
    const rename = fs.rename.bind(fs);
    t.mock.method(fs, 'rename', async (source, target) => {
      if (source !== file) return rename(source, target);
      const intent = JSON.parse(
        await fs.readFile(path.join(path.dirname(target), 'intent.json'), 'utf8')
      );
      const index = path.join(snaps, 'recovery', mutation.snapshot_id);
      assert.equal((await fs.readdir(index)).length, 1);
      assert.equal(await fs.readFile(intent.replacement, 'utf8'), 'before');
      throw new Error('simulated interruption before displacement');
    });
    await assert.rejects(
      engine.revert(mutation.snapshot_id, {
        expectedHashes: { [file]: mutation.hash },
      }),
      /simulated interruption/
    );
    assert.equal(await fs.readFile(file, 'utf8'), 'after');
    assert.equal(
      (await fs.readdir(work)).filter((name) => name.startsWith('.commander-revert-')).length,
      1
    );
  });
});

test('guarded deletion preserves drift during snapshot creation', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'note.txt');
    const mutation = await engine.write(file, 'created');
    const create = engine.snapshots.create.bind(engine.snapshots);
    engine.snapshots.create = async (...args) => {
      await fs.writeFile(file, 'concurrent-change');
      return create(...args);
    };
    await assert.rejects(
      engine.revert(mutation.snapshot_id, {
        expectedHashes: { [file]: mutation.hash },
      }),
      { code: 'STALE_HASH' }
    );
    assert.equal(await fs.readFile(file, 'utf8'), 'concurrent-change');
  });
});

test('process death after displacement leaves recoverable intent, replacement and original inode', async () => {
  await withEngine(async ({ engine, work, snaps, home }) => {
    const file = path.join(work, 'note.txt');
    await engine.write(file, 'before');
    const mutation = await engine.write(file, 'after');
    const source = new URL('../../packages/files/src/index.js', import.meta.url).href;
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import fs from 'node:fs/promises';
      import { FileEngine } from ${JSON.stringify(source)};
      const engine = new FileEngine(${JSON.stringify({ allowedDirectories: [work], snapshotDir: snaps, cwd: work, home })});
      const rename = fs.rename.bind(fs);
      fs.rename = async (source, target) => {
        await rename(source, target);
        if (source === ${JSON.stringify(file)}) process.exit(73);
      };
      await engine.revert(${JSON.stringify(mutation.snapshot_id)}, {
        expectedHashes: ${JSON.stringify({ [file]: mutation.hash })},
      });
    `,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(child.status, 73, child.stderr);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    const index = path.join(snaps, 'recovery', mutation.snapshot_id);
    const [entry] = await fs.readdir(index);
    const intent = JSON.parse(await fs.readFile(path.join(index, entry), 'utf8'));
    assert.deepEqual(JSON.parse(await fs.readFile(intent.recovery_ref, 'utf8')), intent);
    assert.equal(await fs.readFile(intent.displaced, 'utf8'), 'after');
    assert.equal(await fs.readFile(intent.replacement, 'utf8'), 'before');
  });
});

test('guarded deletion retains the removed inode and reports its recovery reference', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'note.txt');
    const mutation = await engine.write(file, 'created');
    const reverted = await engine.revert(mutation.snapshot_id, {
      expectedHashes: { [file]: mutation.hash },
    });
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    const intent = JSON.parse(await fs.readFile(reverted.pre_image_ref, 'utf8'));
    assert.equal(intent.replacement, null);
    assert.equal(await fs.readFile(intent.displaced, 'utf8'), 'created');
  });
});
