import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { HttpMcpClient } from '../../packages/mcp-compat/src/loopback-client.mjs';
import {
  assertHealthyNative,
  assertMachineRunResult,
  classifyScreenshotSkip,
  runFeature,
  screenshotCaptureResult,
  startIsolated,
  stopIsolated,
} from '../../.cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ISOLATED_DEVICE = 'verify-isolated';
const HELPER = path.join(ROOT, '.cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs');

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

test('verification helper never chooses a shared gateway unless its URL is explicit', () => {
  const result = spawnSync(process.execPath, [HELPER, '--feature', 'healthz'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: os.tmpdir(), TMPDIR: os.tmpdir() },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--url is required unless --isolated is used/);
});

test('stopIsolated removes the cwd and propagates a close failure', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-verify-'));
  await fs.writeFile(path.join(cwd, 'keep'), 'x');
  await assert.rejects(
    stopIsolated({
      cwd,
      gateway: {
        async close() {
          throw new Error('close failed');
        },
      },
    }),
    /close failed/
  );
  await assert.rejects(() => fs.access(cwd), /ENOENT/);
});

test('isolated MCP authenticates the configured bearer and rejects missing or wrong tokens', { timeout: 10_000 }, async () => {
  const token = 'verify-test-bearer';
  const isolated = await startIsolated(ROOT, {
    token,
    // Exercise the real HTTP auth boundary without requiring or executing a native binary.
    create(options) {
      return createGateway({
        ...options,
        nativeCommanderdPath: path.join(options.cwd, 'missing-commanderd'),
      });
    },
  });
  const clients = [];
  try {
    const health = await (await fetch(isolated.listening.healthUrl)).json();
    assert.equal(health.auth_required, true);
    for (const supplied of ['', 'wrong-test-bearer', token]) {
      const client = new HttpMcpClient(isolated.listening.url, { token: supplied, timeoutMs: 1000 });
      clients.push(client);
      if (supplied === token) {
        assert.equal((await client.initialize()).serverInfo.name, 'chefgroep-commander-gateway');
        assert.ok(client.sessionId);
      } else {
        await assert.rejects(client.initialize(), { code: 'http_401' });
      }
    }
  } finally {
    for (const client of clients) client.close();
    await stopIsolated(isolated);
  }
});

test('healthy native status cannot hide missing required bearer authentication', () => {
  const health = {
    status: 200,
    json: { status: 'healthy', runtime: { execution_mode: 'native' }, auth_required: false },
  };
  assert.throws(() => assertHealthyNative(health, { requireAuth: true }), /authentication is required/);
  assert.doesNotThrow(() => assertHealthyNative(health, { requireAuth: false }));
  health.json.auth_required = true;
  assert.doesNotThrow(() => assertHealthyNative(health, { requireAuth: true }));
});

test('classifyScreenshotSkip never treats capture failures as no-display skips', () => {
  assert.equal(
    classifyScreenshotSkip({
      rpcError: { code: -32005, data: { code: 'SCREEN_CAPTURE_DISABLED' } },
    })?.reason,
    'SCREEN_CAPTURE_DISABLED'
  );
  assert.equal(
    classifyScreenshotSkip({
      rpcError: { code: -32007, data: { code: 'SCREEN_CAPTURE_AUTH_REQUIRED' } },
    })?.reason,
    'SCREEN_CAPTURE_AUTH_REQUIRED'
  );
  for (const captureCode of [
    'NO_X11_DISPLAY',
    'SCREEN_CAPTURE_FAILED',
    'SCREEN_CAPTURE_INTEGRITY_FAILED',
    'INVALID_CAPTURE_FORMAT',
    'INVALID_HELPER_RESULT',
  ]) {
    assert.equal(
      classifyScreenshotSkip({ rpcError: { code: -32006, data: { code: captureCode } } }),
      null,
      captureCode
    );
  }
  assert.equal(classifyScreenshotSkip({ rpcError: { code: -32006 } }), null);
  assert.equal(classifyScreenshotSkip({ code: 'http_rpc_error' }), null);
  assert.equal(classifyScreenshotSkip({ rpcError: { code: -32603 } }), null);
  assert.equal(classifyScreenshotSkip(new Error('boom')), null);
});

test('shared health prerequisite requires healthy native runtime', () => {
  assert.throws(
    () =>
      assertHealthyNative({
        status: 200,
        json: { status: 'degraded', runtime: { execution_mode: 'native' }, device_id: 'dev' },
      }),
    /healthz status degraded/
  );
  assert.throws(
    () =>
      assertHealthyNative({
        status: 200,
        json: { status: 'healthy', runtime: { execution_mode: 'node' }, device_id: 'dev' },
      }),
    /expected native/
  );
  assert.doesNotThrow(() =>
    assertHealthyNative({
      status: 200,
      json: { status: 'healthy', runtime: { execution_mode: 'native' }, device_id: 'dev' },
    })
  );
});

test('machine.run pass requires the requested session identity', () => {
  const body = {
    status: 'exited',
    exit_code: 0,
    stdout: 'verify-ok',
    device_id: 'dev',
    session_id: 'requested-session',
    job_id: `job_${'a'.repeat(32)}`,
  };
  assert.equal(assertMachineRunResult(body, 'dev', 'requested-session'), body);
  assert.throws(
    () => assertMachineRunResult({ ...body, session_id: 'other-session' }, 'dev', 'requested-session'),
    /session_id mismatch/
  );
});

test('screenshot pass validates ScreenshotResult schema and requested device', () => {
  const sha256 = 'a'.repeat(64);
  const expiresAt = '2026-09-14T12:15:00.000Z';
  const body = {
    protocol: 'chefgroep.commander.protocol.v1',
    schema_version: 1,
    device_id: 'dev',
    mime_type: 'image/png',
    bytes: 8,
    sha256,
    backend: 'xdg-desktop-portal',
    captured_at: '2026-09-14T12:00:00.000Z',
    expires_at: expiresAt,
    file_ref: { kind: 'local-path', path: '/tmp/shot.png', expires_at: expiresAt },
    blob_ref: { kind: 'sha256', id: `sha256:${sha256}`, sha256, bytes: 8 },
    image_included: false,
    image_omit_reason: 'caller_declined',
  };

  assert.throws(() => screenshotCaptureResult(null, 'dev'), /missing structuredContent/);
  assert.throws(
    () => screenshotCaptureResult({ ...body, mime_type: 'image/jpeg' }, 'dev'),
    /mime_type must be image\/png/
  );
  assert.throws(() => screenshotCaptureResult(body, 'other-device'), /device_id mismatch/);

  const capture = screenshotCaptureResult(body, 'dev');
  assert.equal(capture.skipped, false);
  assert.equal(capture.device_id, 'dev');
  assert.equal(capture.has_file_ref, true);
  assert.equal(capture.has_blob_ref, true);
});

test(
  'isolated gateway answers healthz, initialize, tools-list, and machine.run',
  { timeout: 60_000 },
  async (t) => {
    const binary = path.join(ROOT, 'target/release/commanderd');
    try {
      await fs.access(binary, fs.constants.X_OK);
    } catch {
      t.skip('target/release/commanderd is not executable');
      return;
    }

    const isolated = await startIsolated(ROOT);
    try {
      const url = isolated.listening.url;
      const health = await runFeature('healthz', url, ISOLATED_DEVICE, isolated.binary);
      assert.equal(health.status, 'healthy');
      assert.equal(health.execution_mode, 'native');
      assert.match(health.healthUrl, /^http:\/\/127\.0\.0\.1:\d+\/healthz$/);

      const init = await runFeature('mcp-initialize', url, ISOLATED_DEVICE, isolated.binary);
      assert.equal(init.serverInfo.name, 'chefgroep-commander-gateway');
      assert.equal(init.sessionIdPresent, true);

      const listed = await runFeature('tools-list', url, ISOLATED_DEVICE, isolated.binary);
      for (const name of ['machine.run', 'machine.job', 'machine.task', 'machine.screenshot']) {
        assert.equal(listed.tools.includes(name), true, name);
      }

      const run = await runFeature('machine-run', url, ISOLATED_DEVICE, isolated.binary, {
        sessionId: 'verify-isolated-session',
      });
      assert.equal(run.structuredContent.stdout, 'verify-ok');
      assert.equal(run.structuredContent.device_id, ISOLATED_DEVICE);
      assert.equal(run.structuredContent.session_id, 'verify-isolated-session');
      assert.match(run.structuredContent.job_id, /^job_[0-9a-f]{32}$/);
    } finally {
      await stopIsolated(isolated);
    }
  }
);
