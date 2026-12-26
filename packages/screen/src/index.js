import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('./xdg-portal.mjs', import.meta.url));
const MAX_CAPTURE_FILE_BYTES = 64 * 1024 * 1024;
export const DEFAULT_CAPTURE_TIMEOUT_MS = 25_000;
export const HELPER_STDIO_MAX_BYTES = 1024 * 1024;
const CAPTURE_WATCHDOG_SLACK_MS = 2_000;
const WATCHDOG_SIGKILL_GRACE_MS = 1_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MANAGED_SCREEN_RE = /^screen-\d+-[0-9a-f-]+\.png$/i;
export const TYPED_CAPTURE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SCREEN_ENV_KEYS = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'TERM',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP',
  'DESKTOP_SESSION', 'GDK_BACKEND',
]);

export class ScreenCaptureError extends Error {
  constructor(message, code = 'SCREEN_CAPTURE_FAILED', details = {}) {
    super(message);
    this.name = 'ScreenCaptureError';
    this.code = code;
    this.details = details;
  }
}

function appendBoundedStream(chunks, chunk, retainedBytes) {
  if (retainedBytes.value >= HELPER_STDIO_MAX_BYTES) return;
  const remaining = HELPER_STDIO_MAX_BYTES - retainedBytes.value;
  const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
  chunks.push(slice);
  retainedBytes.value += slice.length;
}

function runProcess(command, args, { env, timeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    let killTimer;
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    const stdoutBytes = { value: 0 };
    const stderrBytes = { value: 0 };
    const finish = (fn, value, { cancelKill = true } = {}) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (cancelKill && killTimer) clearTimeout(killTimer);
      fn(value);
    };
    timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore kill races
      }
      killTimer = setTimeout(() => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore kill races
        }
      }, WATCHDOG_SIGKILL_GRACE_MS);
      killTimer.unref?.();
      finish(reject, new ScreenCaptureError('screen helper timed out', 'TIMEOUT'), { cancelKill: false });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => appendBoundedStream(stdout, chunk, stdoutBytes));
    child.stderr.on('data', (chunk) => appendBoundedStream(stderr, chunk, stderrBytes));
    child.once('error', (error) => {
      const missing = error?.code === 'ENOENT';
      finish(
        reject,
        new ScreenCaptureError(
          missing ? 'screen capture helper is not installed' : 'screen helper failed to start',
          missing ? 'HELPER_NOT_FOUND' : 'HELPER_SPAWN_FAILED',
          { command, errno: error?.code },
        ),
      );
    });
    child.once('exit', (code, signal) => {
      finish(resolve, {
        code,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8').trim(),
        stderr: Buffer.concat(stderr).toString('utf8').trim(),
      });
    });
  });
}

export function defaultScreenOutputDir(env = process.env) {
  const stateHome = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), '.local', 'state');
  return path.join(stateHome, 'chefgroep-commander', 'screens');
}

export function buildScreenEnv(env = process.env) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const runtime = env.XDG_RUNTIME_DIR || (uid == null ? null : `/run/user/${uid}`);
  const out = {};
  for (const key of SCREEN_ENV_KEYS) {
    if (env[key] != null && env[key] !== '') out[key] = String(env[key]);
  }
  if (!out.PATH) out.PATH = process.env.PATH || '/usr/bin:/bin';
  if (runtime) out.XDG_RUNTIME_DIR = runtime;
  if (!out.DBUS_SESSION_BUS_ADDRESS && runtime) {
    out.DBUS_SESSION_BUS_ADDRESS = `unix:path=${runtime}/bus`;
  }
  return out;
}


async function ensurePrivateOutputDir(outputDir) {
  await fs.mkdir(outputDir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(outputDir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new ScreenCaptureError('screenshot output path must be a real directory', 'INVALID_OUTPUT_DIR');
  }
  if (process.platform !== 'win32') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    if ((uid != null && stat.uid !== uid) || (stat.mode & 0o077) !== 0) {
      throw new ScreenCaptureError(
        'screenshot output directory must be owned by the service user and mode 0700',
        'INSECURE_OUTPUT_DIR',
        { mode: stat.mode & 0o777, uid: stat.uid },
      );
    }
  }
}

async function assertOutputAbsent(outputPath) {
  try {
    await fs.lstat(outputPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  throw new ScreenCaptureError('refusing to overwrite an existing screenshot path', 'OUTPUT_EXISTS');
}

async function metadataFor(filePath, backend) {
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await fs.open(filePath, openFlags);
  } catch (err) {
    if (err?.code === 'ELOOP') {
      throw new ScreenCaptureError('screen helper did not produce a regular file', 'INVALID_CAPTURE_FILE');
    }
    throw err;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new ScreenCaptureError('screen helper did not produce a regular file', 'INVALID_CAPTURE_FILE');
    }
    if (stat.size < PNG_SIGNATURE.length || stat.size > MAX_CAPTURE_FILE_BYTES) {
      throw new ScreenCaptureError(
        `captured image size ${stat.size} is outside the allowed range`,
        'INVALID_CAPTURE_SIZE',
        { bytes: stat.size, max_bytes: MAX_CAPTURE_FILE_BYTES },
      );
    }
    const signature = Buffer.alloc(PNG_SIGNATURE.length);
    await handle.read(signature, 0, signature.length, 0);
    if (!signature.equals(PNG_SIGNATURE)) {
      throw new ScreenCaptureError('screen helper output is not a PNG', 'INVALID_CAPTURE_FORMAT');
    }
    const hash = crypto.createHash('sha256');
    const chunk = Buffer.alloc(64 * 1024);
    let offset = 0;
    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (process.platform !== 'win32') await handle.chmod(0o600);
    return {
      ok: true,
      backend,
      mime_type: 'image/png',
      path: filePath,
      bytes: stat.size,
      sha256: hash.digest('hex'),
      captured_at: new Date().toISOString(),
    };
  } finally {
    await handle.close();
  }
}

async function capturePortal(outputPath, options = {}) {
  const helperTimeoutMs = options.timeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS;
  const result = await runProcess(
    options.gjsBinary || 'gjs',
    ['-m', HELPER, outputPath, options.interactive ? '1' : '0', String(helperTimeoutMs)],
    { env: buildScreenEnv(options.env), timeoutMs: helperTimeoutMs + CAPTURE_WATCHDOG_SLACK_MS },
  );
  let parsed;
  try {
    parsed = result.stdout ? JSON.parse(result.stdout.slice(result.stdout.lastIndexOf('\n') + 1)) : null;
  } catch {
    throw new ScreenCaptureError('invalid XDG portal helper response', 'INVALID_HELPER_RESULT', {
      backend: 'portal',
    });
  }
  if (!parsed?.ok) {
    const code = TYPED_CAPTURE_CODE_RE.test(parsed?.code) ? parsed.code : 'PORTAL_CAPTURE_FAILED';
    throw new ScreenCaptureError('XDG portal screenshot failed', code, { backend: 'portal' });
  }
  return metadataFor(outputPath, parsed.backend || 'xdg-desktop-portal');
}
async function captureX11(outputPath, options = {}) {
  const env = buildScreenEnv(options.env);
  if (!env.DISPLAY) {
    throw new ScreenCaptureError('no X11 DISPLAY is available', 'NO_X11_DISPLAY', { backend: 'x11' });
  }
  const helperTimeoutMs = options.timeoutMs ?? DEFAULT_CAPTURE_TIMEOUT_MS;
  const result = await runProcess(
    options.x11Binary || 'gnome-screenshot',
    ['-f', outputPath],
    { env, timeoutMs: helperTimeoutMs + CAPTURE_WATCHDOG_SLACK_MS },
  );
  if (result.code !== 0) {
    throw new ScreenCaptureError('X11 screenshot failed', 'X11_CAPTURE_FAILED', { backend: 'x11' });
  }
  return metadataFor(outputPath, 'x11');
}

export async function cleanupExpiredScreenshots(outputDir, { olderThanMs = 15 * 60_000, now = Date.now() } = {}) {
  if (!Number.isFinite(olderThanMs) || olderThanMs < 0) {
    throw new ScreenCaptureError('invalid screenshot retention window', 'INVALID_RETENTION');
  }
  const root = path.resolve(outputDir);
  await ensurePrivateOutputDir(root);
  const entries = await fs.readdir(root, { withFileTypes: true });
  let checked = 0;
  let removed = 0;
  const surviving = [];
  for (const entry of entries) {
    if (!entry.isFile() || !MANAGED_SCREEN_RE.test(entry.name)) continue;
    checked += 1;
    const filePath = path.join(root, entry.name);
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    if (now - stat.mtimeMs < olderThanMs) {
      surviving.push({ path: filePath, expiresInMs: olderThanMs - (now - stat.mtimeMs) });
      continue;
    }
    await fs.unlink(filePath);
    removed += 1;
  }
  return { checked, removed, surviving };
}

// Reschedule per-file deletion for managed screenshots that survived a restart
// but have not yet aged past retention, so their in-memory timers are restored.
export async function rescheduleScreenshotRetention(outputDir, { olderThanMs = 15 * 60_000, now = Date.now() } = {}) {
  const { surviving } = await cleanupExpiredScreenshots(outputDir, { olderThanMs, now });
  const timers = [];
  for (const { path: filePath, expiresInMs } of surviving) {
    const timer = setTimeout(() => {
      fs.unlink(filePath).catch(() => {});
    }, Math.max(0, expiresInMs));
    timer.unref?.();
    timers.push(timer);
  }
  return timers;
}

async function listManagedScreenshots(outputDir) {
  const root = path.resolve(outputDir);
  const live = [];
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return live;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !MANAGED_SCREEN_RE.test(entry.name)) continue;
    const filePath = path.join(root, entry.name);
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    live.push({ path: filePath, bytes: stat.size, mtimeMs: stat.mtimeMs });
  }
  return live;
}

export async function measureManagedScreenshots(outputDir) {
  const live = await listManagedScreenshots(outputDir);
  return {
    files: live.length,
    bytes: live.reduce((sum, item) => sum + item.bytes, 0),
  };
}

export async function reconcileScreenshotRetention(outputDir, { olderThanMs = 15 * 60_000, now = Date.now() } = {}) {
  const cleaned = await cleanupExpiredScreenshots(outputDir, { olderThanMs, now });
  return {
    ...cleaned,
    live: (cleaned.surviving || []).map((item) => ({ path: item.path, remainingMs: item.expiresInMs })),
  };
}

async function runCapture(outputPath, options) {
  const backend = options.backend || 'auto';
  if (backend === 'portal') return capturePortal(outputPath, options);
  if (backend === 'x11') return captureX11(outputPath, options);
  if (backend !== 'auto') {
    throw new ScreenCaptureError(`unknown screen-capture backend ${backend}`, 'INVALID_BACKEND');
  }

  const env = buildScreenEnv(options.env);
  const sessionType = String(env.XDG_SESSION_TYPE || '').toLowerCase();
  if (sessionType === 'x11') {
    return captureX11(outputPath, { ...options, env });
  }

  // Wayland/unknown sessions stay under desktop-portal authority. A portal
  // denial, cancellation or timeout must never be converted into an X11 bypass.
  try {
    return await capturePortal(outputPath, { ...options, env });
  } catch (error) {
    if (error instanceof ScreenCaptureError) throw error;
    throw new ScreenCaptureError(
      'XDG portal screenshot failed',
      TYPED_CAPTURE_CODE_RE.test(error?.code) ? error.code : 'PORTAL_CAPTURE_FAILED',
      { backend: 'portal' },
    );
  }
}

export async function captureScreen(options = {}) {
  const outputDir = path.resolve(options.outputDir || defaultScreenOutputDir(options.env));
  await ensurePrivateOutputDir(outputDir);
  const name = options.filename || `screen-${Date.now()}-${crypto.randomUUID()}.png`;
  if (path.basename(name) !== name || !name.endsWith('.png')) {
    throw new ScreenCaptureError('screenshot filename must be a plain .png name', 'INVALID_FILENAME');
  }
  const outputPath = path.join(outputDir, name);
  await assertOutputAbsent(outputPath);
  try {
    return await runCapture(outputPath, options);
  } catch (error) {
    await fs.unlink(outputPath).catch(() => {});
    if (error instanceof ScreenCaptureError) throw error;
    throw new ScreenCaptureError(
      'screen capture failed',
      error?.code === 'ENOENT' ? 'INVALID_CAPTURE_FILE' : 'SCREEN_CAPTURE_FAILED',
    );
  }
}
