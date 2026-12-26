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
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  if (buf.includes('"shutdown"')) {
    require('node:fs').writeFileSync(${JSON.stringify(marker).replace(/'/g, "\\'")}, '');
    process.exit(0);
  }
});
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
    requestTimeoutMs: 500,
  });
  try {
    await client.start();
    await assert.rejects(
      () => client.request('snapshot', { job_id: 'job-stall' }),
      /'snapshot' timed out after 500ms/,
    );
    assert.equal(client.pending.size, 0);
    // A later request registers and times out independently.
    await assert.rejects(() => client.request('runtime'), /'runtime' timed out after 500ms/);
    assert.equal(client.pending.size, 0);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('a supervisor that never becomes ready rejects within requestTimeoutMs', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-ready-timeout-'));
  const binary = path.join(cwd, 'fake-supervise');
  // Stays alive but never announces readiness.
  await fs.writeFile(binary, `#!/usr/bin/env node
setInterval(() => {}, 1e9);
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'native-tasks-runtime.json'),
    deviceId: 'dev-client',
    requestTimeoutMs: 50,
  });
  try {
    const started = Date.now();
    await assert.rejects(
      () => client.request('runtime'),
      /did not become ready within 50ms/,
    );
    assert.ok(Date.now() - started < 1_000, 'readiness timeout must bound the request');
    assert.equal(client.pending.size, 0);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('close bounds shutdown and kills a supervisor that ignores it', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-shutdown-timeout-'));
  const binary = path.join(cwd, 'fake-supervise');
  // Becomes ready but never answers the shutdown request.
  await fs.writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-client', reconcile: {} }) + '\\n');
setInterval(() => {}, 1e9);
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'native-tasks-runtime.json'),
    deviceId: 'dev-client',
    requestTimeoutMs: 30_000,
    shutdownTimeoutMs: 50,
  });
  try {
    await client.start();
    const started = Date.now();
    await client.close();
    assert.ok(Date.now() - started < 1_000, 'close must not wait for the request timeout');
    assert.equal(client.closed, true);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('shutdownTimeoutMs must be a positive number', () => {
  for (const bad of [0, -1, Number.NaN, '5s']) {
    assert.throws(
      () => new CommanderdClient({
        commanderdPath: '/bin/true',
        statePath: '/tmp/state.json',
        deviceId: 'dev-x',
        shutdownTimeoutMs: bad,
      }),
      /shutdownTimeoutMs/,
    );
  }
});

test('waitForExit resolves on job_exit, buffers fast exits, and cleans up waiters', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-exit-events-'));
  const binary = path.join(cwd, 'fake-supervise');
  await fs.writeFile(binary, `#!/usr/bin/env node
const readline = require('node:readline');
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-client', reconcile: {}, events: ['job_exit'] }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.action === 'spawn' && req.job_id === 'job-fast') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, snapshot: { job_id: req.job_id, state: 'running' } }) + '\\n');
    process.stdout.write(JSON.stringify({ event: 'job_exit', job_id: req.job_id, snapshot: { job_id: req.job_id, state: 'exited', exit_code: 0, stdout: 'fast-out', stderr: '' } }) + '\\n');
    return;
  }
  if (req.action === 'spawn' && req.job_id === 'job-delayed') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, snapshot: { job_id: req.job_id, state: 'running' } }) + '\\n');
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ event: 'job_exit', job_id: req.job_id, snapshot: { job_id: req.job_id, state: 'exited', exit_code: 0, stdout: 'delayed-out', stderr: 'delayed-err' } }) + '\\n');
    }, 30);
    return;
  }
  if (req.action === 'shutdown') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, cancelled_jobs: 0 }) + '\\n');
    process.exit(0);
  }
});
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'runtime.json'),
    deviceId: 'dev-client',
  });
  try {
    await client.start();
    assert.equal(client.supportsExitEvents(), true);

    // Fast-exit race: job_exit arrives before waitForExit is called.
    await client.spawn({ job_id: 'job-fast' });
    await new Promise((r) => setTimeout(r, 20));
    const fast = await client.waitForExit('job-fast', { timeoutMs: 1_000 });
    assert.equal(fast.stdout, 'fast-out');
    assert.equal(client.exitWaiters.size, 0);
    assert.equal(client.terminalEvents.size, 0);

    // Normal async delivery.
    await client.spawn({ job_id: 'job-delayed' });
    const delayed = await client.waitForExit('job-delayed', { timeoutMs: 1_000 });
    assert.equal(delayed.stdout, 'delayed-out');
    assert.equal(delayed.stderr, 'delayed-err');
    assert.equal(client.exitWaiters.size, 0);

    // Timeout cleans up waiter.
    await assert.rejects(
      () => client.waitForExit('job-never', { timeoutMs: 25 }),
      (err) => err.code === 'JOB_WAIT_TIMEOUT',
    );
    assert.equal(client.exitWaiters.size, 0);

    // AbortSignal cleans up waiter.
    const ac = new AbortController();
    const abortedWait = client.waitForExit('job-abort', { timeoutMs: 5_000, signal: ac.signal });
    assert.equal(client.exitWaiters.size, 1);
    ac.abort();
    await assert.rejects(() => abortedWait, (err) => err.code === 'JOB_WAIT_ABORTED');
    assert.equal(client.exitWaiters.size, 0);

    await client.close();
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('unexpected supervisor crash rejects all pending exit waiters without leaking', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-exit-crash-'));
  const binary = path.join(cwd, 'fake-supervise');
  await fs.writeFile(binary, `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-client', reconcile: {}, events: ['job_exit'] }) + '\\n');
setInterval(() => {}, 1e9);
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'runtime.json'),
    deviceId: 'dev-client',
  });
  try {
    await client.start();
    const wait1 = client.waitForExit('job-crash-1', { timeoutMs: 10_000 });
    const wait2 = client.waitForExit('job-crash-2', { timeoutMs: 10_000 });
    assert.equal(client.exitWaiters.size, 2);
    client.killForTest('SIGKILL');
    await assert.rejects(() => wait1, /commanderd supervisor exited/);
    await assert.rejects(() => wait2, /commanderd supervisor exited/);
    assert.equal(client.exitWaiters.size, 0);
    assert.equal(client.terminalEvents.size, 0);
  } finally {
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('snapshot sends include_output: false only when requested and preserves default payload', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-client-snapshot-opts-'));
  const binary = path.join(cwd, 'fake-supervise');
  await fs.writeFile(binary, `#!/usr/bin/env node
const readline = require('node:readline');
process.stdout.write(JSON.stringify({ event: 'ready', device_id: 'dev-client', reconcile: {} }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.action === 'shutdown') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, cancelled_jobs: 0 }) + '\\n');
    process.exit(0);
  }
  const omit = req.include_output === false;
  process.stdout.write(JSON.stringify({
    id: req.id,
    ok: true,
    snapshot: {
      job_id: req.job_id,
      state: 'running',
      stdout: omit ? '' : 'full-out',
      stderr: omit ? '' : 'full-err',
      stdout_cursor: 8,
      stderr_cursor: 8,
      has_include_output_key: Object.prototype.hasOwnProperty.call(req, 'include_output'),
      include_output: req.include_output ?? null,
    },
  }) + '\\n');
});
`, { mode: 0o700 });
  const client = new CommanderdClient({
    commanderdPath: binary,
    statePath: path.join(cwd, 'native-tasks-runtime.json'),
    deviceId: 'dev-client',
  });
  try {
    const meta = await client.snapshot('job-1', { includeOutput: false });
    assert.equal(meta.has_include_output_key, true);
    assert.equal(meta.include_output, false);
    assert.equal(meta.stdout, '');
    assert.equal(meta.stderr, '');
    assert.equal(meta.stdout_cursor, 8);

    const full = await client.snapshot('job-1');
    assert.equal(full.has_include_output_key, false);
    assert.equal(full.stdout, 'full-out');
    assert.equal(full.stderr, 'full-err');
    assert.equal(full.stdout_cursor, 8);
  } finally {
    await client.close();
    client.killForTest('SIGKILL');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
