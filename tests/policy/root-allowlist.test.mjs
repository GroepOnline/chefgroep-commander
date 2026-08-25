import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AllowlistError, FileEngine } from '../../packages/files/src/index.js';
import { Policy, PolicyDeniedError } from '../../packages/policy/src/index.js';

async function withTmp(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'che-166-root-'));
  const work = path.join(root, 'work');
  const snaps = path.join(root, 'snaps');
  const home = path.join(root, 'home');
  await fs.mkdir(work);
  await fs.mkdir(snaps);
  await fs.mkdir(home);
  try {
    return await fn({ root, work, snaps, home });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('allowedDirectories "/" is fail-closed without trusted fs.read:/', async () => {
  await withTmp(async ({ work, snaps, home, root }) => {
    const engine = new FileEngine({
      allowedDirectories: ['/'],
      snapshotDir: snaps,
      cwd: work,
      home,
    });
    await assert.rejects(
      () => engine.write(path.join(work, 'x.txt'), 'nope'),
      (err) => err instanceof AllowlistError && /fail-closed/.test(err.message),
    );
    await assert.rejects(() => engine.write(path.join(root, 'outside.txt'), 'nope'), AllowlistError);
  });
});

test('trusted + fs.write:/ + allowedDirectories "/" may world-open writes', async () => {
  await withTmp(async ({ work, snaps, home }) => {
    const policy = Policy.trusted({
      principal: { id: 'admin', kind: 'human' },
      allowedDirectories: ['/'],
      capabilities: ['fs.read:/', 'fs.write:/'],
    });
    const engine = new FileEngine({
      allowedDirectories: ['/'],
      snapshotDir: snaps,
      cwd: work,
      home,
      policy,
    });
    const file = path.join(work, 'ok.txt');
    const result = await engine.write(file, 'trusted-root\n');
    assert.equal(result.applied, true);
    assert.equal(await fs.readFile(file, 'utf8'), 'trusted-root\n');
  });
});

test('empty allowedDirectories remains fail-closed even with a policy object', async () => {
  await withTmp(async ({ work, snaps, home }) => {
    const engine = new FileEngine({
      allowedDirectories: [],
      snapshotDir: snaps,
      cwd: work,
      home,
      policy: Policy.sandboxed({ allowedDirectories: [] }),
    });
    await assert.rejects(() => engine.write(path.join(work, 'x.txt'), 'x'), AllowlistError);
  });
});

test('allowlisted path still needs fs.write capability', async () => {
  await withTmp(async ({ work, snaps, home }) => {
    const policy = Policy.sandboxed({
      principal: { id: 'mcp', kind: 'chatgpt' },
      allowedDirectories: [],
    });
    const engine = new FileEngine({
      allowedDirectories: [work],
      snapshotDir: snaps,
      cwd: work,
      home,
      policy,
    });
    await assert.rejects(() => engine.write(path.join(work, 'x.txt'), 'x'), PolicyDeniedError);
  });
});
