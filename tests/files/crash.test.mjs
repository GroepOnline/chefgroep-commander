import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { withEngine } from './helpers.mjs';

test('crash before rename preserves the original file', async () => {
  await withEngine(async ({ engine, work }) => {
    const file = path.join(work, 'keep.txt');
    await engine.write(file, 'original\n');
    await assert.rejects(
      () => engine.write(file, 'clobbered\n', {
        onBeforeRename: async () => {
          const err = new Error('injected crash before rename');
          err.code = 'CRASH_BEFORE_RENAME';
          throw err;
        },
      }),
      /injected crash before rename/,
    );
    assert.equal(await fs.readFile(file, 'utf8'), 'original\n');
  });
});
