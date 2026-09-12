import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  classifyScreenshotSkip,
  runFeature,
  screenshotCaptureResult,
  startIsolated,
  stopIsolated,
} from '../../.cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ISOLATED_DEVICE = 'verify-isolated';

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

test('classifyScreenshotSkip only skips typed capture codes', () => {
  assert.equal(
    classifyScreenshotSkip({ rpcError: { code: -32005 } })?.reason,
    'SCREEN_CAPTURE_DISABLED'
  );
  assert.equal(
    classifyScreenshotSkip({ rpcError: { code: -32007 } })?.reason,
    'SCREEN_CAPTURE_AUTH_REQUIRED'
  );
  assert.equal(classifyScreenshotSkip({ rpcError: { code: -32006 } })?.reason, 'no-display');
  assert.equal(classifyScreenshotSkip({ rpcError: { code: -32006 } }, ':0'), null);
  assert.equal(classifyScreenshotSkip({ rpcError: { code: -32006 } }, 'wayland-0'), null);
  assert.equal(classifyScreenshotSkip({ code: 'http_rpc_error' }), null);
  assert.equal(classifyScreenshotSkip({ rpcError: { code: -32603 } }), null);
  assert.equal(classifyScreenshotSkip(new Error('boom')), null);
});

test('screenshot pass requires file_ref or blob_ref', () => {
  assert.throws(() => screenshotCaptureResult(null), /missing structuredContent/);
  assert.throws(() => screenshotCaptureResult({ device_id: 'dev' }), /missing file_ref\/blob_ref/);
  const viaFile = screenshotCaptureResult({
    device_id: 'dev',
    backend: 'xdg',
    image_included: false,
    file_ref: { kind: 'local-path', path: '/tmp/shot.png' },
  });
  assert.equal(viaFile.skipped, false);
  assert.equal(viaFile.has_file_ref, true);
  assert.equal(viaFile.has_blob_ref, false);
  const viaBlob = screenshotCaptureResult({
    device_id: 'dev',
    blob_ref: { kind: 'sha256', id: 'sha256:abc' },
  });
  assert.equal(viaBlob.has_blob_ref, true);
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
        cancelAfter: false,
      });
      assert.equal(run.structuredContent.stdout, 'verify-ok');
      assert.equal(run.structuredContent.device_id, ISOLATED_DEVICE);
      assert.match(run.structuredContent.job_id, /^job_[0-9a-f]{32}$/);
    } finally {
      await stopIsolated(isolated);
    }
  }
);
