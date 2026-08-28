import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildScreenEnv,
  captureScreen,
  cleanupExpiredScreenshots,
  defaultScreenOutputDir,
  HELPER_STDIO_MAX_BYTES,
  reconcileScreenshotRetention,
  rescheduleScreenshotRetention,
  ScreenCaptureError,
} from '../../packages/screen/src/index.js';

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
      (error) => error instanceof ScreenCaptureError && error.code === 'HELPER_NOT_FOUND',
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

test('default screenshot directory is XDG state, not os.tmpdir()', () => {
  assert.equal(
    defaultScreenOutputDir({ XDG_STATE_HOME: '/var/lib/test-state' }),
    path.join('/var/lib/test-state', 'chefgroep-commander', 'screens'),
  );
  assert.equal(
    defaultScreenOutputDir({ HOME: '/home/screen-user' }),
    path.join('/home/screen-user', '.local', 'state', 'chefgroep-commander', 'screens'),
  );
});

test('capture rejects non-PNG output, existing files and insecure output dirs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-hardening-'));
  try {
    const bad = await executable(dir, 'bad-shot', `printf 'not-a-png' > "$2"`);
    await assert.rejects(
      captureScreen({ outputDir: dir, filename: 'bad.png', backend: 'x11', x11Binary: bad, env: { ...process.env, DISPLAY: ':99' } }),
      (error) => error instanceof ScreenCaptureError && error.code === 'INVALID_CAPTURE_FORMAT',
    );
    await assert.rejects(fs.stat(path.join(dir, 'bad.png')), (error) => error?.code === 'ENOENT');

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


test('Wayland portal denial never falls back to X11', async () => {
  for (const code of ['CANCELLED', 'TIMEOUT', 'PORTAL_DENIED']) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-consent-'));
    try {
      const secret = `leak-${code}-not-for-rpc`;
      const portal = await executable(
        dir,
        'fake-gjs',
        `printf '%s\\n' '{"ok":false,"code":"${code}","message":"${secret}","uri":"file:///${secret}","outputPath":"/${secret}"}'; printf '${secret}' >&2`,
      );
      const marker = path.join(dir, 'x11-called');
      const x11 = await executable(dir, 'fake-x11', `touch "${marker}"; printf '\\211PNG\\r\\n\\032\\nX11' > "$2"`);
      await assert.rejects(
        captureScreen({
          outputDir: dir,
          filename: 'consent.png',
          backend: 'auto',
          gjsBinary: portal,
          x11Binary: x11,
          env: { ...process.env, XDG_SESSION_TYPE: 'wayland', DISPLAY: ':99', WAYLAND_DISPLAY: 'wayland-0' },
        }),
        (error) => {
          assert.equal(error instanceof ScreenCaptureError, true);
          assert.equal(error.code, code);
          const dump = JSON.stringify({ message: error.message, details: error.details });
          assert.equal(dump.includes(secret), false);
          assert.equal(dump.includes(marker), false);
          return true;
        },
      );
      await assert.rejects(fs.stat(marker), (error) => error?.code === 'ENOENT');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

test('invalid portal helper stdout does not leak helper pipes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-invalid-helper-'));
  try {
    const secret = 'leak-invalid-helper-stdout';
    const portal = await executable(dir, 'fake-gjs', `printf '%s\\n' '${secret}'`);
    await assert.rejects(
      captureScreen({
        outputDir: dir,
        filename: 'bad.json.png',
        backend: 'portal',
        gjsBinary: portal,
        env: { ...process.env, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
      }),
      (error) => {
        assert.equal(error instanceof ScreenCaptureError, true);
        assert.equal(error.code, 'INVALID_HELPER_RESULT');
        assert.equal(JSON.stringify({ message: error.message, details: error.details }).includes(secret), false);
        return true;
      },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('portal backend returns bounded PNG metadata without invoking X11', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-portal-ok-'));
  try {
    const portal = await executable(
      dir,
      'fake-gjs',
      `printf '\\211PNG\\r\\n\\032\\nPORT' > "$3"; printf '%s\\n' '{"ok":true,"backend":"xdg-desktop-portal"}'`,
    );
    const marker = path.join(dir, 'x11-called');
    const x11 = await executable(dir, 'fake-x11', `touch "${marker}"; printf '\\211PNG\\r\\n\\032\\nX11' > "$2"`);
    const result = await captureScreen({
      outputDir: dir,
      filename: 'portal.png',
      backend: 'portal',
      gjsBinary: portal,
      x11Binary: x11,
      env: { ...process.env, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
    });
    assert.equal(result.backend, 'xdg-desktop-portal');
    assert.equal(result.mime_type, 'image/png');
    const expected = Buffer.concat([PNG, Buffer.from('PORT')]);
    assert.equal(result.bytes, expected.length);
    assert.equal(result.sha256, crypto.createHash('sha256').update(expected).digest('hex'));
    await assert.rejects(fs.stat(marker), (error) => error?.code === 'ENOENT');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('cleanup removes only expired Commander-managed screenshot files', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-retention-'));
  try {
    const oldManaged = path.join(dir, 'screen-1000-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png');
    const freshManaged = path.join(dir, 'screen-2000-11111111-2222-3333-4444-555555555555.png');
    const unrelated = path.join(dir, 'keep-me.png');
    await fs.writeFile(oldManaged, PNG);
    await fs.writeFile(freshManaged, PNG);
    await fs.writeFile(unrelated, PNG);
    const now = Date.now();
    await fs.utimes(oldManaged, new Date(now - 120_000), new Date(now - 120_000));
    await fs.utimes(freshManaged, new Date(now - 10_000), new Date(now - 10_000));
    const result = await cleanupExpiredScreenshots(dir, { olderThanMs: 60_000, now });
    assert.equal(result.checked, 2);
    assert.equal(result.removed, 1);
    await assert.rejects(fs.stat(oldManaged), (error) => error?.code === 'ENOENT');
    assert.ok((await fs.stat(freshManaged)).isFile());
    assert.ok((await fs.stat(unrelated)).isFile());
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('reschedule reports surviving managed files and reschedules their deletion', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-resched-'));
  try {
    const oldManaged = path.join(dir, 'screen-1000-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png');
    const freshManaged = path.join(dir, 'screen-2000-11111111-2222-3333-4444-555555555555.png');
    await fs.writeFile(oldManaged, PNG);
    await fs.writeFile(freshManaged, PNG);
    const now = Date.now();
    await fs.utimes(oldManaged, new Date(now - 120_000), new Date(now - 120_000));
    await fs.utimes(freshManaged, new Date(now - 10_000), new Date(now - 10_000));
    const timers = await rescheduleScreenshotRetention(dir, { olderThanMs: 60_000, now });
    await assert.rejects(fs.stat(oldManaged), (error) => error?.code === 'ENOENT');
    assert.ok((await fs.stat(freshManaged)).isFile());
    assert.equal(timers.length, 1);
    for (const timer of timers) clearTimeout(timer);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('startup retention returns remaining TTL for live managed files', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-rearm-'));
  try {
    const live = path.join(dir, 'screen-3000-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png');
    const expired = path.join(dir, 'screen-4000-11111111-2222-3333-4444-555555555555.png');
    await fs.writeFile(live, PNG);
    await fs.writeFile(expired, PNG);
    const now = Date.now();
    await fs.utimes(live, new Date(now - 10_000), new Date(now - 10_000));
    await fs.utimes(expired, new Date(now - 120_000), new Date(now - 120_000));
    const result = await reconcileScreenshotRetention(dir, { olderThanMs: 60_000, now });
    assert.equal(result.removed, 1);
    assert.equal(result.live.length, 1);
    assert.equal(result.live[0].path, live);
    assert.ok(result.live[0].remainingMs >= 49_000 && result.live[0].remainingMs <= 51_000);
    await assert.rejects(fs.stat(expired), (error) => error?.code === 'ENOENT');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('watchdog timeout bounds helper stdio and returns typed TIMEOUT without flood', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-stdio-cap-'));
  try {
    const marker = 'CHE223-STDIO-FLOOD-MUST-NOT-LEAK';
    const floodBytes = HELPER_STDIO_MAX_BYTES + 64 * 1024;
    const portal = await executable(
      dir,
      'fake-gjs',
      `head -c ${floodBytes} /dev/zero | tr '\\0' 'x' >&2
printf '%s' '${marker}' >&2
while true; do sleep 1; done`,
    );
    await assert.rejects(
      captureScreen({
        outputDir: dir,
        filename: 'stdio-cap.png',
        backend: 'portal',
        gjsBinary: portal,
        timeoutMs: 50,
        env: { ...process.env, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
      }),
      (error) => {
        assert.equal(error instanceof ScreenCaptureError, true);
        assert.equal(error.code, 'TIMEOUT');
        const dump = JSON.stringify({ message: error.message, details: error.details });
        assert.equal(dump.includes(marker), false);
        assert.equal(error.details?.stdout, undefined);
        assert.equal(error.details?.stderr, undefined);
        return true;
      },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('watchdog SIGKILLs helper that ignores SIGTERM', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-sigkill-'));
  try {
    const portal = await executable(
      dir,
      'fake-gjs',
      `trap '' TERM
echo $$ > "$3.pid"
while true; do sleep 0.05; done`,
    );
    await assert.rejects(
      captureScreen({
        outputDir: dir,
        filename: 'sigkill.png',
        backend: 'portal',
        gjsBinary: portal,
        timeoutMs: 50,
        env: { ...process.env, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
      }),
      (error) => error instanceof ScreenCaptureError && error.code === 'TIMEOUT',
    );
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const pid = Number(await fs.readFile(path.join(dir, 'sigkill.png.pid'), 'utf8'));
    assert.ok(Number.isInteger(pid) && pid > 1);
    assert.throws(() => process.kill(pid, 0), (error) => error?.code === 'ESRCH');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('portal helper receives the capture timeout so GLib and parent stay aligned', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-screen-timeout-'));
  try {
    const portal = await executable(
      dir,
      'fake-gjs',
      'printf "%s" "$5" > "$3.timeout"; printf "%s\\n" \'{"ok":false,"code":"CANCELLED"}\'',
    );
    await assert.rejects(
      captureScreen({
        outputDir: dir,
        filename: 'timed.png',
        backend: 'portal',
        gjsBinary: portal,
        timeoutMs: 25_000,
        env: { ...process.env, XDG_SESSION_TYPE: 'wayland' },
      }),
      (error) => error instanceof ScreenCaptureError && error.code === 'CANCELLED',
    );
    assert.equal(await fs.readFile(path.join(dir, 'timed.png.timeout'), 'utf8'), '25000');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
