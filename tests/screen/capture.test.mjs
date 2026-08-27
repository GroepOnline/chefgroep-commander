import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { captureScreen, ScreenCaptureError } from '../../packages/screen/src/index.js';

async function executable(dir, name, body) {
  const file = path.join(dir, name);
  await fs.writeFile(file, `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  return file;
}

test('x11 backend returns bounded PNG metadata and content hash', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-test-'));
  try {
    const fake = await executable(dir, 'fake-shot', "printf 'fake-png' > \"$2\"");
    const result = await captureScreen({
      outputDir: dir,
      filename: 'screen.png',
      backend: 'x11',
      x11Binary: fake,
      env: { ...process.env, DISPLAY: ':99' },
    });
    assert.equal(result.backend, 'x11');
    assert.equal(result.mime_type, 'image/png');
    assert.equal(result.bytes, 8);
    assert.equal(result.sha256, crypto.createHash('sha256').update('fake-png').digest('hex'));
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
