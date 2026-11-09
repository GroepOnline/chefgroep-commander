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

test('close actually sends the shutdown request to a live child', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-close-'));
  const marker = path.join(cwd, 'shutdown-received');
  const binary = path.join(cwd, 'fake-supervise');
  await fs.writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-client', reconcile: {} }) + '\\n');
require('node:fs').writeFileSync(${JSON.stringify(marker).replace(/'/g, "\\'")}, '');
let buf = '';
process.stdin.on('data', (d) => { buf += d; if (buf.includes('"shutdown"')) process.exit(0); });
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'native-tasks-runtime.json'),
    deviceId: 'dev-client',
  });
  try {
    await client.start();
    await client.close();
    await fs.access(marker);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('request clears pending when stdin.write reports an async callback error', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-write-async-'));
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
    client.child.stdin.write = (_chunk, callback) => {
      queueMicrotask(() => callback(new Error('async stdin exploded')));
      return true;
    };
    await assert.rejects(() => client.request('snapshot', { job_id: 'job-async' }), /async stdin exploded/);
    assert.equal(client.pending.size, 0);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('requestTimeoutMs must be a positive number', () => {
  for (const bad of [0, -1, Number.NaN, '30s']) {
    assert.throws(
      () => new CommanderdClient({
        commanderdPath: '/bin/true',
        statePath: '/tmp/state.json',
        deviceId: 'dev-x',
        requestTimeoutMs: bad,
      }),
      /requestTimeoutMs/,
    );
  }
});

test('a stalled supervisor request rejects after requestTimeoutMs and cleans pending state', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-timeout-'));
  const binary = path.join(cwd, 'fake-supervise');
  // Emits the ready event but never answers any request.
  await fs.writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-client', reconcile: {} }) + '\\n');
setInterval(() => {}, 1e9);
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'native-tasks-runtime.json'),
    deviceId: 'dev-client',
    requestTimeoutMs: 50,
  });
  try {
    await client.start();
    await assert.rejects(
      () => client.request('snapshot', { job_id: 'job-stall' }),
      /'snapshot' timed out after 50ms/,
    );
    assert.equal(client.pending.size, 0);
    // A later request registers and times out independently.
    await assert.rejects(() => client.request('runtime'), /'runtime' timed out after 50ms/);
    assert.equal(client.pending.size, 0);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
