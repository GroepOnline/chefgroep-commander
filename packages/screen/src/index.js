import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('./xdg-portal.mjs', import.meta.url));

export class ScreenCaptureError extends Error {
  constructor(message, code = 'SCREEN_CAPTURE_FAILED', details = {}) {
    super(message);
    this.name = 'ScreenCaptureError';
    this.code = code;
    this.details = details;
  }
}

function runProcess(command, args, { env, timeoutMs = 25_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new ScreenCaptureError('screen helper timed out', 'TIMEOUT'));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8').trim(),
        stderr: Buffer.concat(stderr).toString('utf8').trim(),
      });
    });
  });
}

function screenEnv(env = process.env) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const runtime = env.XDG_RUNTIME_DIR || (uid == null ? null : `/run/user/${uid}`);
  return {
    ...env,
    ...(runtime ? { XDG_RUNTIME_DIR: runtime } : {}),
    ...(env.DBUS_SESSION_BUS_ADDRESS || !runtime
      ? {}
      : { DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` }),
  };
}
async function metadataFor(filePath, backend) {
  const bytes = await fs.readFile(filePath);
  const stat = await fs.stat(filePath);
  return {
    ok: true,
    backend,
    mime_type: 'image/png',
    path: filePath,
    bytes: stat.size,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    captured_at: new Date().toISOString(),
  };
}

async function capturePortal(outputPath, options = {}) {
  const result = await runProcess(
    options.gjsBinary || 'gjs',
    ['-m', HELPER, outputPath, options.interactive ? '1' : '0'],
    { env: screenEnv(options.env), timeoutMs: options.timeoutMs },
  );
  let parsed;
  try {
    parsed = result.stdout ? JSON.parse(result.stdout.split('\n').at(-1)) : null;
  } catch {
    throw new ScreenCaptureError('invalid XDG portal helper response', 'INVALID_HELPER_RESULT', result);
  }
  if (!parsed?.ok) {
    throw new ScreenCaptureError(
      parsed?.message || result.stderr || 'XDG portal screenshot failed',
      parsed?.code || 'PORTAL_CAPTURE_FAILED',
      parsed || result,
    );
  }
  return metadataFor(outputPath, parsed.backend || 'xdg-desktop-portal');
}
async function captureX11(outputPath, options = {}) {
  const env = screenEnv(options.env);
  if (!env.DISPLAY) {
    throw new ScreenCaptureError('no X11 DISPLAY is available', 'NO_X11_DISPLAY');
  }
  const result = await runProcess(
    options.x11Binary || 'gnome-screenshot',
    ['-f', outputPath],
    { env, timeoutMs: options.timeoutMs },
  );
  if (result.code !== 0) {
    throw new ScreenCaptureError(
      result.stderr || `X11 screenshot helper exited ${result.code}`,
      'X11_CAPTURE_FAILED',
      result,
    );
  }
  return metadataFor(outputPath, 'x11');
}

export async function captureScreen(options = {}) {
  const outputDir = path.resolve(
    options.outputDir || path.join(os.tmpdir(), 'chefgroep-commander', 'screens'),
  );
  await fs.mkdir(outputDir, { recursive: true, mode: 0o700 });
  const name = options.filename || `screen-${Date.now()}-${crypto.randomUUID()}.png`;
  if (path.basename(name) !== name || !name.endsWith('.png')) {
    throw new ScreenCaptureError('screenshot filename must be a plain .png name', 'INVALID_FILENAME');
  }
  const outputPath = path.join(outputDir, name);
  const backend = options.backend || 'auto';
  if (backend === 'portal') return capturePortal(outputPath, options);
  if (backend === 'x11') return captureX11(outputPath, options);

  let portalError = null;
  try {
    return await capturePortal(outputPath, options);
  } catch (error) {
    portalError = error;
  }
  try {
    return await captureX11(outputPath, options);
  } catch (x11Error) {
    throw new ScreenCaptureError(
      'no supported screen-capture backend succeeded',
      'SCREEN_CAPTURE_UNAVAILABLE',
      {
        portal: { code: portalError?.code, message: portalError?.message },
        x11: { code: x11Error?.code, message: x11Error?.message },
      },
    );
  }
}
