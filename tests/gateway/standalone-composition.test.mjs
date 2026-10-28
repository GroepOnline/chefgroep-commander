// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const exec = promisify(execFile);

test('standalone gateway executes bounded tasks without optional services and isolates provider failure', { timeout: 20_000 }, async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-standalone-'));
  try {
    const { stdout } = await exec(process.execPath, [fileURLToPath(new URL('./fixtures/standalone-composition.mjs', import.meta.url))], {
      cwd,
      // No inherited credentials, ingress, provider, native daemon or user config.
      env: { HOME: cwd, PATH: '/usr/bin:/bin', COMMANDER_TEST_ISOLATED: '1' },
      timeout: 15_000,
    });
    assert.match(stdout, /standalone composition verified/);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
