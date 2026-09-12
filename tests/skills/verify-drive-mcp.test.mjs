import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startIsolated, stopIsolated } from '../../.cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs';

async function verifyDirs() {
  const names = await fs.readdir(os.tmpdir());
  return new Set(names.filter((name) => name.startsWith('commander-verify-')));
}

test('startIsolated removes the temp dir when listen fails', async () => {
  const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-fixture-root-'));
  const fixtureBinary = path.join(fixtureRoot, 'target/release/commanderd');
  await fs.mkdir(path.dirname(fixtureBinary), { recursive: true });
  await fs.writeFile(fixtureBinary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  try {
    const before = await verifyDirs();
    let closed = false;
    let options = null;
    await assert.rejects(
      () =>
        startIsolated(fixtureRoot, {
          create(opts) {
            options = opts;
            return {
              async listen() {
                throw new Error('listen failed');
              },
              async close() {
                closed = true;
              },
            };
          },
        }),
      /listen failed/
    );
    assert.equal(closed, true);
    assert.equal(options.host, '127.0.0.1');
    assert.equal(options.port, 0);
    assert.equal(options.persistDir.startsWith(options.cwd), true);
    const after = await verifyDirs();
    for (const name of after) {
      assert.equal(before.has(name), true, name);
    }
  } finally {
    await fs.rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('stopIsolated removes the cwd when close throws', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-verify-'));
  await fs.writeFile(path.join(cwd, 'keep'), 'x');
  await stopIsolated({
    cwd,
    gateway: {
      async close() {
        throw new Error('close failed');
      },
    },
  });
  await assert.rejects(() => fs.access(cwd), /ENOENT/);
});
