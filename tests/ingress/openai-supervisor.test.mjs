import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { OpenAiTunnelRuntime } from '../../packages/ingress-openai-tunnel/src/runtime.mjs';
import { makeAdapterHarness } from './helpers.mjs';

// Bug 3: readiness deadline must match the child startup wait, not a fixed 4s.
test('readiness timeout defaults to 60s and is configurable', () => {
  const defaultRuntime = new OpenAiTunnelRuntime();
  assert.equal(defaultRuntime._readyTimeoutMs, 60_000);
  const custom = new OpenAiTunnelRuntime({ readyTimeoutMs: 250 });
  assert.equal(custom._readyTimeoutMs, 250);
});

test('readiness probes use the remaining startup deadline', async () => {
  const harness = await makeAdapterHarness();
  let probeDuration;
  const runtime = new OpenAiTunnelRuntime({
    readyTimeoutMs: 50,
    fetchImpl: async (_url, { signal }) =>
      new Promise((_, reject) => {
        const onAbort = () => {
          probeDuration = Date.now() - startedAt;
          reject(signal.reason);
        };
        const startedAt = Date.now();
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }),
  });
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  try {
    await runtime.start();
    assert.ok(probeDuration < 1000, `probe exceeded startup deadline: ${probeDuration}ms`);
  } finally {
    await runtime.stop();
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

// Bug 1: a foreground start whose readiness never comes must not permanently
// give up. It should return a snapshot (not throw) and arm a backoff retry.
test('foreground start that never becomes ready schedules a reconnect instead of dying', async () => {
  const harness = await makeAdapterHarness();
  const runtime = new OpenAiTunnelRuntime({ readyTimeoutMs: 200 });
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  // Child starts but never serves health, so readiness times out.
  runtime._plan.env.FAKE_TUNNEL_NO_HEALTH = '1';
  try {
    const snap = await runtime.start();
    // start() resolved rather than throwing.
    assert.equal(snap.state, 'reconnecting');
    assert.ok(runtime._monitor, 'a backoff retry must be armed');
    assert.ok(runtime.snapshot().reconnect_count >= 1);
    assert.notEqual(runtime.snapshot().state, 'failed');
  } finally {
    await runtime.stop();
    assert.equal(runtime._monitor, null, 'stop must clear the pending retry');
    assert.equal(runtime.snapshot().state, 'stopped');
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

// Bug 1: reconnect must survive a slow/failed retry and keep trying.
test('reconnect keeps retrying after a failed attempt (epoch is not bumped on failure)', async () => {
  const harness = await makeAdapterHarness();
  const runtime = new OpenAiTunnelRuntime({ readyTimeoutMs: 100 });
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  // Child stays up but never serves health, so every attempt times out.
  runtime._plan.env.FAKE_TUNNEL_NO_HEALTH = '1';
  try {
    await runtime.start();
    const firstCount = runtime.snapshot().reconnect_count;
    const deadline = Date.now() + 5000;
    while (runtime.snapshot().reconnect_count <= firstCount && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const snap = runtime.snapshot();
    assert.ok(snap.reconnect_count > firstCount, 'retries must keep incrementing');
    assert.notEqual(snap.state, 'stopped');
    assert.notEqual(snap.state, 'failed');
  } finally {
    await runtime.stop();
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

// Bug 2: status is written to the doctor-read XDG path when config omits status_file.
test('status persists to XDG_STATE_HOME default when status_file is unset', async () => {
  const harness = await makeAdapterHarness({ omitStatusFile: true });
  assert.equal(harness.adapter.status_file, undefined);
  const stateHome = path.join(harness.root, 'state');
  const runtime = new OpenAiTunnelRuntime({ env: { ...process.env, XDG_STATE_HOME: stateHome } });
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  await runtime.start();
  try {
    const expected = path.join(stateHome, 'chefgroep-commander', 'ingress-status.json');
    assert.equal(runtime.statusFilePath(), expected);
    const status = JSON.parse(await fs.readFile(expected, 'utf8'));
    assert.equal(status.adapter_id, 'chatgpt-secure-mcp');
    assert.equal(status.state, 'running');
  } finally {
    await runtime.stop();
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});

test('COMMANDER_INGRESS_STATUS_FILE overrides the XDG default', async () => {
  const harness = await makeAdapterHarness({ omitStatusFile: true });
  const explicit = path.join(harness.root, 'explicit-status.json');
  const runtime = new OpenAiTunnelRuntime({
    env: { ...process.env, COMMANDER_INGRESS_STATUS_FILE: explicit },
  });
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  assert.equal(runtime.statusFilePath(), explicit);
  await fs.rm(harness.root, { recursive: true, force: true });
});

// Bug 4: managed-runtime start leaves no foreground child, so the runtime
// snapshot must flag use_managed_runtime for the CLI to keep the loop alive.
test('managed-runtime start reports use_managed_runtime with no foreground child', async () => {
  const harness = await makeAdapterHarness({ supervision: 'managed-runtime' });
  const runtime = new OpenAiTunnelRuntime();
  await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
  runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
  const started = await runtime.start();
  try {
    assert.equal(started.use_managed_runtime, true);
    assert.equal(started.state, 'running');
    // No foreground child: the CLI must supply its own keep-alive.
    assert.equal(started.pid, null);
    assert.equal(runtime._child, null);
  } finally {
    await runtime.stop();
    assert.equal(runtime.snapshot().state, 'stopped');
    await fs.rm(harness.root, { recursive: true, force: true });
  }
});
