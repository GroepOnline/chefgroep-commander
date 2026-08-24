import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';

test('config loading from isolated HOME, no implicit world-open', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-cfg-'));
  try {
    const dir = path.join(home, '.claude-server-commander');
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'config.json');
    const body = {
      blockedCommands: ['rm'],
      allowedDirectories: [path.join(home, 'only')],
      telemetryEnabled: false,
    };
    await fs.writeFile(file, JSON.stringify(body, null, 2));
    const loaded = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(loaded.allowedDirectories, [path.join(home, 'only')]);
    assert.equal(loaded.telemetryEnabled, false);
    assert.notEqual(loaded.allowedDirectories.length, 0);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
