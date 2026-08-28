import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CommanderdClient } from '../../packages/jobs/src/commanderd-client.js';

test('request does not leak pending entries when stdin.write throws', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-write-'));
  const binary = path.join(cwd, 'fake-supervise');
  await fs.writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-client', reconcile: {} }) + '\\n');
setInterval(() => {}, 1e9);
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'native-tasks-runtime.json'),
    deviceId: 'dev-client',
  });
  try {
    await client.start();
    client.child.stdin.write = () => {
      throw new Error('stdin exploded');
    };
    await assert.rejects(() => client.request('snapshot', { job_id: 'job-1' }), /stdin exploded/);
    assert.equal(client.pending.size, 0);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
