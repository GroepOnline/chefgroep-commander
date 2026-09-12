import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startIsolated } from '../../.cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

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
    await assert.rejects(
      () =>
        startIsolated(fixtureRoot, {
          create() {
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
    const after = await verifyDirs();
    for (const name of after) {
      assert.equal(before.has(name), true, name);
    }
  } finally {
    await fs.rm(fixtureRoot, { recursive: true, force: true });
  }
});
