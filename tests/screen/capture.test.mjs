import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildScreenEnv, captureScreen, ScreenCaptureError } from '../../packages/screen/src/index.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function executable(dir, name, body) {
  const file = path.join(dir, name);
  await fs.writeFile(file, `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  return file;
}

test('x11 backend returns bounded PNG metadata and content hash', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-test-'));
  try {
    const fake = await executable(dir, 'fake-shot', "printf '\\211PNG\\r\\n\\032\\nFAKE' > \"$2\"");
    const result = await captureScreen({
      outputDir: dir,
      filename: 'screen.png',
      backend: 'x11',
      x11Binary: fake,
      env: { ...process.env, DISPLAY: ':99' },
    });
    assert.equal(result.backend, 'x11');
    assert.equal(result.mime_type, 'image/png');
    const expected = Buffer.concat([PNG, Buffer.from('FAKE')]);
    assert.equal(result.bytes, expected.length);
    assert.equal(result.sha256, crypto.createHash('sha256').update(expected).digest('hex'));
    if (process.platform !== 'win32') {
      const stat = await fs.stat(result.path);
      assert.equal(stat.mode & 0o777, 0o600);
    }
    assert.equal(result.path, path.join(dir, 'screen.png'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('capture rejects path traversal and fails closed without a backend', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-test-'));
  try {
    await assert.rejects(
      captureScreen({ outputDir: dir, filename: '../escape.png', backend: 'x11' }),
      (error) => error instanceof ScreenCaptureError && error.code === 'INVALID_FILENAME',
    );
    await assert.rejects(
      captureScreen({
        outputDir: dir,
        filename: 'none.png',
        backend: 'x11',
        x11Binary: '/definitely/missing/screenshot-helper',
        env: { ...process.env, DISPLAY: ':99' },
      }),
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});


test('screen helper env is allowlisted and strips service secrets', () => {
  const env = buildScreenEnv({
    PATH: '/usr/bin',
    HOME: '/home/test',
    XDG_RUNTIME_DIR: '/run/user/1000',
    DISPLAY: ':0',
    WAYLAND_DISPLAY: 'wayland-0',
    CHEF_FAKE_SERVICE_TOKEN: 'must-not-leak',
    AWS_SECRET_ACCESS_KEY: 'must-not-leak-either',
  });
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.DISPLAY, ':0');
  assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/user/1000/bus');
  assert.equal(env.CHEF_FAKE_SERVICE_TOKEN, undefined);
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
});

test('capture rejects non-PNG output, existing files and insecure output dirs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-hardening-'));
  try {
    const bad = await executable(dir, 'bad-shot', `printf 'not-a-png' > "$2"`);
    await assert.rejects(
      captureScreen({ outputDir: dir, filename: 'bad.png', backend: 'x11', x11Binary: bad, env: { ...process.env, DISPLAY: ':99' } }),
      (error) => error instanceof ScreenCaptureError && error.code === 'INVALID_CAPTURE_FORMAT',
    );

    const existing = path.join(dir, 'existing.png');
    await fs.writeFile(existing, PNG);
    await assert.rejects(
      captureScreen({ outputDir: dir, filename: 'existing.png', backend: 'x11', x11Binary: bad, env: { ...process.env, DISPLAY: ':99' } }),
      (error) => error instanceof ScreenCaptureError && error.code === 'OUTPUT_EXISTS',
    );

    if (process.platform !== 'win32') {
      const openDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-open-'));
      try {
        await fs.chmod(openDir, 0o755);
        await assert.rejects(
          captureScreen({ outputDir: openDir, filename: 'shot.png', backend: 'x11', x11Binary: bad, env: { ...process.env, DISPLAY: ':99' } }),
          (error) => error instanceof ScreenCaptureError && error.code === 'INSECURE_OUTPUT_DIR',
        );
      } finally {
        await fs.rm(openDir, { recursive: true, force: true });
      }
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
