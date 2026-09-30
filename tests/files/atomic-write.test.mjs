import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { atomicWriteFile } from '../../packages/files/src/atomic-write.js';

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-atomic-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('atomic writes stage privately on the destination filesystem and retain creation modes', async (t) => {
  const root = await workspace(t);
  const target = path.join(root, 'note.txt');
  const result = await atomicWriteFile(target, 'replacement', {
    onBeforeRename: async (temporary, destination) => {
      assert.equal(destination, target);
      assert.notEqual(path.dirname(temporary), root);
      assert.equal(path.dirname(path.dirname(temporary)), root);
      assert.equal((await fs.stat(path.dirname(temporary))).mode & 0o777, 0o700);
      assert.equal(await fs.readFile(temporary, 'utf8'), 'replacement');
    },
  });
  assert.equal(result.bytes, Buffer.byteLength('replacement'));
  assert.equal(await fs.readFile(target, 'utf8'), 'replacement');
  assert.equal((await fs.stat(target)).mode & 0o777, 0o666 & ~process.umask());
  assert.deepEqual(await fs.readdir(root), ['note.txt']);
});

test('atomic writes reject a pre-existing temporary symlink without touching its target', async (t) => {
  const root = await workspace(t);
  const target = path.join(root, 'note.txt');
  const victim = path.join(root, 'unrelated.txt');
  await fs.writeFile(target, 'original');
  await fs.writeFile(victim, 'untouched');
  const open = fs.open.bind(fs);
  let injected = false;
  t.mock.method(fs, 'open', async (file, flags, ...args) => {
    if (!injected && typeof flags === 'string' && flags.startsWith('w')) {
      injected = true;
      await fs.symlink(victim, file);
    }
    return open(file, flags, ...args);
  });
  await assert.rejects(atomicWriteFile(target, 'replacement'), { code: 'EEXIST' });
  assert.equal(injected, true);
  assert.equal(await fs.readFile(victim, 'utf8'), 'untouched');
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  assert.deepEqual((await fs.readdir(root)).sort(), ['note.txt', 'unrelated.txt']);
});

test('failure before rename preserves the target and removes temporary content', async (t) => {
  const root = await workspace(t);
  const target = path.join(root, 'note.txt');
  await fs.writeFile(target, 'original');
  await assert.rejects(atomicWriteFile(target, 'replacement', {
    onBeforeRename() {
      throw new Error('injected pre-rename failure');
    },
  }), /injected pre-rename failure/);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(root), ['note.txt']);
});

test('partial-write failure closes the handle and removes staged bytes', async (t) => {
  const root = await workspace(t);
  const target = path.join(root, 'note.txt');
  await fs.writeFile(target, 'original');
  const open = fs.open.bind(fs);
  let closed = false;
  t.mock.method(fs, 'open', async (file, flags, ...args) => {
    const handle = await open(file, flags, ...args);
    if (flags !== 'wx') return handle;
    return {
      async writeFile() {
        await handle.writeFile('partial replacement');
        throw new Error('injected write failure');
      },
      async close() {
        await handle.close();
        closed = true;
      },
    };
  });
  await assert.rejects(atomicWriteFile(target, 'replacement'), /injected write failure/);
  assert.equal(closed, true);
  assert.equal(await fs.readFile(target, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(root), ['note.txt']);
});

test('rename failure leaves no temporary file or staging directory', async (t) => {
  const root = await workspace(t);
  const target = path.join(root, 'existing-directory');
  await fs.mkdir(target);
  await assert.rejects(atomicWriteFile(target, 'replacement'));
  assert.equal((await fs.stat(target)).isDirectory(), true);
  assert.deepEqual(await fs.readdir(root), ['existing-directory']);
});
