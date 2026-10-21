#!/usr/bin/env node
// Offline video export for the checked-in GSAP composition.
// Browser and FFmpeg are system tools, not redistributed package contents.
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';

const root = dirname(fileURLToPath(import.meta.url));

function usage() {
  console.log('Usage: sh hf.sh render [-c composition.html] -o output.mp4 [--start SECONDS] [--duration SECONDS] [--fps FPS] [--no-audio]');
  console.log('       sh hf.sh doctor');
}

function options(argv) {
  const result = { composition: 'index.html', output: 'out/new-render.mp4', start: 0, duration: null, fps: null, noAudio: false };
  for (let i = 0; i < argv.length; i++) {
    let token = argv[i];
    if (token === '--no-audio') { result.noAudio = true; continue; }
    if (token === '--help' || token === '-h') { result.help = true; continue; }
    let key;
    let value;
    if (token.includes('=')) {
      [key, value] = [token.slice(0, token.indexOf('=')), token.slice(token.indexOf('=') + 1)];
    } else {
      key = token;
      if (i === argv.length - 1) throw new Error('Missing value for ' + token);
      value = argv[++i];
    }
    const names = { '-c': 'composition', '--composition': 'composition', '-o': 'output', '--output': 'output', '--start': 'start', '--duration': 'duration', '-f': 'fps', '--fps': 'fps' };
    const name = names[key];
    if (!name) throw new Error('Unknown option: ' + key);
    result[name] = value;
  }
  return result;
}

function number(value, name, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new Error('Invalid ' + name + ': ' + value);
  return parsed;
}

async function checkTool(path, name) {
  if (!path || !isAbsolute(path)) throw new Error(name + ' is not available as an absolute executable path');
  const s = await stat(path);
  if (!s.isFile() && !s.isSymbolicLink()) throw new Error(name + ' is not an executable file');
}

async function render(argv) {
  const o = options(argv);
  if (o.help) return usage();
  if (process.platform !== 'linux') throw new Error('This isolated video launcher requires Linux');
  if (!process.env.VIDEO_BROWSER_BIN) throw new Error('Chromium/Chrome/Brave not found. Install one locally before rendering.');
  // The shell launcher intentionally exports only this browser path, not its calling environment.
  const browserPath = resolve(process.env.VIDEO_BROWSER_BIN);
  await checkTool(browserPath, 'Browser');
  const config = JSON.parse(await readFile(join(root, 'video-render.json'), 'utf8'));
  const width = number(config.width, 'width', 1, 7680);
  const height = number(config.height, 'height', 1, 4320);
  const fps = number(o.fps ?? config.fps, 'fps', 1, 60);
  if (!Number.isInteger(fps) || !Number.isInteger(width) || !Number.isInteger(height)) throw new Error('Integer width, height, fps required');
  const start = number(o.start, 'start', 0, 86400);
  const composition = resolve(root, o.composition);
  if (!(composition === join(root, 'index.html') || (composition.startsWith(root + '/') && composition.endsWith('.html')))) {
    throw new Error('Composition must be an HTML file within the isolated video directory');
  }
  const output = resolve(root, o.output);
  if (!output.endsWith('.mp4')) throw new Error('Output must be an MP4 file');
  // Chrome's Unix domain socket path is limited (~108 bytes). Playwright creates
  // private temporary profiles; keep that parent path short even in deep worktrees.
  process.env.TMPDIR = '/tmp';
  const launchArgs = ['--disable-dev-shm-usage', '--allow-file-access-from-files', '--no-first-run'];
  if (process.env.VIDEO_BROWSER_NO_SANDBOX === '1') launchArgs.push('--no-sandbox');
  const browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: launchArgs
  });
  let encoder;
  try {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(composition).href, { waitUntil: 'load', timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    const timeline = await page.evaluate(() => {
      const element = document.querySelector('#root');
      const tl = window.__timelines?.main;
      if (!element || !tl || typeof tl.time !== 'function') throw new Error('Missing root or GSAP timeline');
      tl.pause(0);
      return { duration: Number(element.dataset.duration), timelineDuration: tl.duration() };
    });
    const total = number(timeline.duration, 'composition duration', 0.1, 86400);
    if (start >= total) throw new Error('Start exceeds composition duration');
    const duration = number(o.duration ?? (total - start), 'duration', 0.01, total);
    if (start + duration > total + 0.00001) throw new Error('Clip extends beyond composition duration');
    const frames = Math.round(duration * fps);
    if (frames < 1) throw new Error('Render requires at least one frame');
    const audioFile = join(root, 'assets/narration-normalized.wav');
    let hasAudio = false;
    if (!o.noAudio) {
      const s = await stat(audioFile);
      if (s.size < 1000) throw new Error('Narration appears to be a Git LFS pointer; run git lfs pull or use --no-audio');
      hasAudio = true;
    }
    const ffargs = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-vcodec', 'png', '-i', 'pipe:0'];
    if (hasAudio) ffargs.push('-ss', String(start), '-i', audioFile);
    ffargs.push('-t', String(frames / fps), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p');
    if (hasAudio) ffargs.push('-c:a', 'aac', '-b:a', '160k'); else ffargs.push('-an');
    ffargs.push('-movflags', '+faststart', output);
    encoder = spawn('ffmpeg', ffargs, { cwd: root, stdio: ['pipe', 'ignore', 'pipe'] });
    let errors = '';
    encoder.stderr.on('data', (chunk) => { errors = (errors + chunk.toString()).slice(-6000); });
    const finished = new Promise((ok, fail) => {
      encoder.on('error', fail);
      encoder.on('close', (code) => code === 0 ? ok() : fail(new Error('FFmpeg exited ' + code + ': ' + errors)));
    });
    page.setDefaultTimeout(20000);
    for (let i = 0; i < frames; i++) {
      const second = start + i / fps;
      if (i === 0) console.log('WIKI_VIDEO_CAPTURE_BEGIN');
      // Do not return GSAP's cyclic Timeline object across the Playwright protocol.
      await page.evaluate((time) => { window.__timelines.main.pause(time, true); }, second);
      if (i === 0) console.log('WIKI_VIDEO_TIMELINE_SEEK_OK');
      const png = await page.screenshot({ type: 'png', timeout: 20000 });
      if (i === 0) console.log('WIKI_VIDEO_FIRST_PNG_BYTES=' + png.length);
      if (!encoder.stdin.write(png)) await once(encoder.stdin, 'drain');
    }
    encoder.stdin.end();
    await finished;
    await context.close();
    console.log(JSON.stringify({ output, codec: 'h264', width, height, fps, frames, seconds: frames / fps, hasAudio }));
  } finally {
    if (encoder && !encoder.killed && encoder.exitCode === null) encoder.kill('SIGTERM');
    await browser.close();
  }
}

async function main() {
  const [command = '--help', ...argv] = process.argv.slice(2);
  if (command === '--help' || command === '-h') return usage();
  if (command === 'doctor') {
    console.log('WIKI_VIDEO_NODE=' + process.version);
    console.log('WIKI_VIDEO_BROWSER=' + (process.env.VIDEO_BROWSER_BIN || 'missing'));
    return;
  }
  if (command !== 'render') throw new Error('Unsupported command: ' + command);
  await render(argv);
}
main().catch((err) => { console.error('WIKI_VIDEO_RENDER_FAILED: ' + err.message); process.exitCode = 1; });
