#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SAMPLE_PAIRS as PAIRS,
  benchmarkFingerprint,
  gitOutput,
  assertCompleteBaseline,
} from './commanderd-evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BINARY = path.join(ROOT, 'target/release/commanderd');
const IDLE_MS = 1000;
const OUTPUT_LIMIT = 1024 * 1024;
const CLAIM =
  'Measure release commanderd supervise-json idle RSS/CPU and cold run-json /bin/true. Compare with a fresh stock Node process. commanderd also persists a ledger; these cold timings do not measure equivalent feature work or hot execution.';
const elapsedMs = (start) => Number(process.hrtime.bigint() - start) / 1e6;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function summarize(samples) {
  if (!samples.length || samples.some((n) => !Number.isFinite(n) || n < 0))
    throw new Error('no samples or invalid samples');
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return { n: sorted.length, median, min: sorted[0], max: sorted[sorted.length - 1] };
}

export function series(samples, label, errors) {
  if (!samples.length) {
    errors.push(`${label}: no samples`);
    return null;
  }
  return summarize(samples);
}

function clockTicks() {
  const ticks = Number(
    execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8', timeout: 5000 }).trim()
  );
  if (!Number.isFinite(ticks) || ticks <= 0) throw new Error('invalid CLK_TCK');
  return ticks;
}

function readProc(pid) {
  const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1]);
  const rest = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/);
  const ticks = Number(rest[11]) + Number(rest[12]);
  if (!Number.isFinite(rss) || !Number.isFinite(ticks))
    throw new Error(`proc unreadable for ${pid}`);
  return { rss, ticks };
}

async function sampleLive(pid, ms, hertz) {
  const start = readProc(pid);
  const rss = [start.rss];
  let wchan = '';
  const begin = process.hrtime.bigint();
  while (elapsedMs(begin) < ms) {
    await sleep(50);
    rss.push(readProc(pid).rss);
    wchan = fs.readFileSync(`/proc/${pid}/wchan`, 'utf8').trim();
  }
  const end = readProc(pid);
  const elapsed = elapsedMs(begin) / 1000;
  return {
    rssKib: summarize(rss),
    cpuPctOneCore: ((end.ticks - start.ticks) / hertz / elapsed) * 100,
    wchan,
  };
}

// Attach before the first await. Completion never rejects, so cleanup can always
// reap the owned process, including spawn errors and deadline failures.
export function spawnObserved(command, args, options) {
  const child = spawn(command, args, options);
  let failure;
  const observed = { child, closed: false, done: null };
  observed.done = new Promise((resolve) => {
    child.once('error', (error) => {
      failure = error;
    });
    child.stdin?.on('error', (error) => {
      failure ??= error;
    });
    child.once('close', (code, signal) => {
      observed.closed = true;
      resolve({ code, signal, error: failure });
    });
  });
  return observed;
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function waitClose(observed, ms = 5000) {
  const result = await within(observed.done, ms);
  if (result.error) throw result.error;
  return result;
}

export async function stopObserved(observed, graceMs = 2000) {
  if (observed.closed) return;
  observed.child.kill('SIGTERM');
  try {
    await within(observed.done, graceMs);
  } catch {
    observed.child.kill('SIGKILL');
    // Do not begin another sample or remove its ledger until close is observed.
    await within(observed.done, 2000);
  }
}

export function readReady(observed, ms = 2000) {
  const { child } = observed;
  return new Promise((resolve, reject) => {
    let bytes = Buffer.alloc(0);
    const finish = (error, value) => {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.off('close', onClose);
      child.off('error', onError);
      if (error) reject(error);
      else resolve(value);
    };
    const onError = (error) => finish(error);
    const onClose = (code) => finish(new Error(`supervise closed ${code} before ready`));
    const onData = (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > 64 * 1024) return finish(new Error('ready output exceeds 64 KiB'));
      const nl = bytes.indexOf(10);
      if (nl === -1) return;
      try {
        finish(null, JSON.parse(bytes.subarray(0, nl).toString('utf8')));
      } catch (error) {
        finish(error);
      }
    };
    const timer = setTimeout(() => finish(new Error('supervise ready timed out')), ms);
    child.stdout.on('data', onData);
    child.once('error', onError);
    child.once('close', onClose);
  });
}

function collectOutput(stream, observed) {
  const chunks = [];
  let size = 0;
  stream.on('data', (chunk) => {
    size += chunk.length;
    if (size > OUTPUT_LIMIT) observed.child.kill('SIGKILL');
    else chunks.push(chunk);
  });
  return () => {
    if (size > OUTPUT_LIMIT) throw new Error('child output exceeds 1 MiB');
    return Buffer.concat(chunks).toString('utf8');
  };
}

async function idleProcess(command, args, hertz, cleanup) {
  const observed = spawnObserved(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  observed.child.stderr.resume();
  try {
    const ready = await readReady(observed);
    if (ready.event !== 'ready') throw new Error('ready event missing');
    observed.child.stdout.resume();
    await sleep(200); // Equal stabilization time after each ready event.
    if (observed.closed) throw new Error('idle process closed before sample');
    const sample = await sampleLive(observed.child.pid, IDLE_MS, hertz);
    if (observed.closed || observed.child.exitCode !== null || observed.child.signalCode !== null)
      throw new Error('idle process exited during sample');
    return sample;
  } finally {
    await stopObserved(observed);
    cleanup?.();
  }
}

async function idleCommander(binary, hertz) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commanderd-idle-'));
  return idleProcess(
    binary,
    ['supervise-json', '--state', path.join(dir, 'runtime.json'), '--device', 'dev_bench'],
    hertz,
    () => fs.rmSync(dir, { recursive: true, force: true })
  );
}

async function idleNode(hertz) {
  return idleProcess(
    process.execPath,
    ['-e', 'process.stdout.write("{\\"event\\":\\"ready\\"}\\n"); setInterval(() => {}, 1 << 30)'],
    hertz
  );
}

export async function runTrueCommander(binary = BINARY, { removeState = fs.rmSync } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commanderd-run-'));
  const payload = JSON.stringify({
    state_path: path.join(dir, 'runtime.json'),
    device_id: 'dev_bench',
    session_id: 'ses_bench',
    job_id: 'job_bench',
    executable: '/bin/true',
    args: [],
    cwd: dir,
    timeout_ms: 5000,
    wait: 'exit',
  });
  const started = process.hrtime.bigint();
  const observed = spawnObserved(binary, ['run-json'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const stdout = collectOutput(observed.child.stdout, observed);
  const stderr = collectOutput(observed.child.stderr, observed);
  observed.child.stdin.end(payload);
  try {
    const { code, signal } = await waitClose(observed);
    const ms = elapsedMs(started); // Both arms end on close; cleanup is outside timing.
    const parsed = JSON.parse(stdout());
    const exitCode = parsed?.snapshot?.exit_code;
    const state = parsed?.snapshot?.state;
    return {
      ok: code === 0 && exitCode === 0 && state === 'exited',
      ms,
      processExit: code,
      signal,
      exitCode,
      state,
      stderr: stderr().slice(0, 200),
    };
  } finally {
    await stopObserved(observed);
    removeState(dir, { recursive: true, force: true });
  }
}

async function timedProcess(command, args) {
  const start = process.hrtime.bigint();
  const observed = spawnObserved(command, args, { stdio: 'ignore' });
  try {
    const { code, signal } = await waitClose(observed);
    return { ms: elapsedMs(start), processExit: code, signal };
  } finally {
    await stopObserved(observed);
  }
}

function buildRelease() {
  const args = [
    'build',
    '--locked',
    '--release',
    '-p',
    'commanderd',
    '--bin',
    'commanderd',
    '--target-dir',
    path.join(ROOT, 'target'),
    '--message-format=json-render-diagnostics',
  ];
  const build = spawnSync('cargo', args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '2' },
  });
  if (build.error || build.status !== 0)
    throw new Error(`release build failed: ${build.error?.message || build.stderr}`);
  const artifacts = build.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const binary = artifacts.find(
    (item) =>
      item.reason === 'compiler-artifact' && item.target?.name === 'commanderd' && item.executable
  )?.executable;
  if (!binary || !fs.existsSync(binary))
    throw new Error('release build emitted no commanderd executable');
  return binary;
}

export async function measure() {
  if (process.platform !== 'linux')
    throw new Error('this /proc benchmark requires a Linux fleet runner');
  if (process.env.NODE_OPTIONS?.trim() || process.env.LD_PRELOAD?.trim()) {
    throw new Error(
      'benchmark requires uninstrumented processes: disable APM injection for this command and clear NODE_OPTIONS/LD_PRELOAD before launching Node'
    );
  }
  const source = {
    git_head: gitOutput(ROOT, ['rev-parse', 'HEAD']).trim(),
    sha256: benchmarkFingerprint(ROOT),
  };
  const binaryPath = buildRelease(); // Prove the measured binary came from these sources.
  const binary = fs.readFileSync(binaryPath);
  const binaryHash = createHash('sha256').update(binary).digest('hex');
  const rustc = execFileSync('rustc', ['--version'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
  }).trim();
  const hertz = clockTicks();
  const errors = [];
  const idleCommanderRss = [],
    idleCommanderCpu = [],
    idleNodeRss = [],
    idleNodeCpu = [];
  const runCommander = [],
    runNode = [],
    wchans = [],
    startupMs = [];
  const arms = [
    [
      'idle-commanderd',
      async () => {
        const s = await idleCommander(binaryPath, hertz);
        idleCommanderRss.push(s.rssKib.median);
        idleCommanderCpu.push(s.cpuPctOneCore);
        wchans.push(s.wchan);
      },
    ],
    [
      'idle-node',
      async () => {
        const s = await idleNode(hertz);
        idleNodeRss.push(s.rssKib.median);
        idleNodeCpu.push(s.cpuPctOneCore);
      },
    ],
    [
      'run-json',
      async () => {
        const s = await runTrueCommander(binaryPath);
        if (!s.ok) throw new Error(JSON.stringify(s));
        runCommander.push(s.ms);
      },
    ],
    [
      'node-true',
      async () => {
        const s = await timedProcess(process.execPath, [
          '-e',
          'require("node:child_process").execFileSync("/bin/true")',
        ]);
        if (s.processExit !== 0) throw new Error(`exit ${s.processExit}, signal ${s.signal}`);
        runNode.push(s.ms);
      },
    ],
  ];
  for (let i = 0; i < PAIRS; i += 1) {
    const order = i % 2 ? [arms[1], arms[0], arms[3], arms[2]] : arms;
    for (const [name, run] of order) {
      try {
        await run();
      } catch (error) {
        errors.push(`${name}: ${error.message}`);
      }
    }
  }
  for (let i = 0; i < PAIRS; i += 1) {
    try {
      const s = await timedProcess(binaryPath, []);
      if (s.processExit !== 2) throw new Error(`exit ${s.processExit}, signal ${s.signal}`);
      startupMs.push(s.ms);
    } catch (error) {
      errors.push(`no-args: ${error.message}`);
    }
  }
  if (source.sha256 !== benchmarkFingerprint(ROOT))
    errors.push('benchmark source changed during build or measurement');
  if (binaryHash !== createHash('sha256').update(fs.readFileSync(binaryPath)).digest('hex'))
    errors.push('release binary changed during measurement');
  const idleCpu = series(idleCommanderCpu, 'idle-commanderd-cpu', errors);
  const idleRss = series(idleCommanderRss, 'idle-commanderd-rss', errors);
  const nodeRss = series(idleNodeRss, 'idle-node-rss', errors);
  const nodeCpu = series(idleNodeCpu, 'idle-node-cpu', errors);
  const runCmd = series(runCommander, 'run-json', errors);
  const runNd = series(runNode, 'node-true', errors);
  const startup = series(startupMs, 'no-args', errors);
  const cpuResolutionPct = 100000 / (hertz * IDLE_MS);
  const cpu = (s) =>
    s.median === 0
      ? `below ${cpuResolutionPct}% of one core at this clock resolution`
      : `${s.median.toFixed(3)}% of one core`;
  return {
    schema_version: 2,
    claim: CLAIM,
    measured_at: new Date().toISOString(),
    source,
    host: {
      hostname: os.hostname(),
      nproc: os.cpus().length,
      loadavg: os.loadavg(),
      node: process.version,
      node_executable: process.execPath,
      platform: process.platform,
      arch: process.arch,
    },
    binary: {
      path: path.relative(ROOT, binaryPath),
      bytes: binary.length,
      sha256: binaryHash,
      profile: 'release',
      rustc,
    },
    verdict: errors.length
      ? `Inconclusive: ${errors.join('; ')}`
      : `Idle commanderd median ${idleRss.median} KiB RSS, CPU ${cpu(idleCpu)}. Idle Node median ${nodeRss.median} KiB RSS, CPU ${cpu(nodeCpu)}. Cold /bin/true: commanderd median ${runCmd.median.toFixed(2)} ms, Node median ${runNd.median.toFixed(2)} ms. Five complete pairs; both runtimes include startup, and commanderd also writes its ledger.`,
    idle: {
      sample_ms: IDLE_MS,
      stabilization_ms: 200,
      pairs: PAIRS,
      clock_ticks: hertz,
      cpu_resolution_pct_one_core: cpuResolutionPct,
      commanderd: { rss_kib: idleRss, cpu_pct_one_core: idleCpu, wchan: [...new Set(wchans)] },
      node: { rss_kib: nodeRss, cpu_pct_one_core: nodeCpu },
    },
    run_bin_true: { pairs: PAIRS, commanderd_ms: runCmd, node_ms: runNd },
    errors,
    limiter_probe: {
      note: 'The no-args exit-2 usage path measures startup without spawning a job. Its gap to run-json also includes request parsing, fork/exec and ledger persistence; it does not isolate those costs.',
      no_args_ms: startup,
    },
    checklist: {
      limiter:
        'RSS is VmRSS; CPU is process clock ticks over a monotonic interval. Zero ticks gives a resolution bound, not proof of zero CPU. Both cold arms end on close before ledger cleanup.',
      tuned:
        'cargo build --locked --release precedes every measurement. Node is process.execPath. Arms alternate order within pairs.',
      errors_counted: true,
      work_checked:
        'Both idle arms must emit ready and remain alive. run-json must exit 0 with snapshot.exit_code 0 and state exited; Node must complete /bin/true successfully. Owned processes must close before the next sample.',
    },
  };
}

export function writeBaseline(report, destination) {
  assertCompleteBaseline(report);
  const dest = path.resolve(destination);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const temp = fs.mkdtempSync(path.join(path.dirname(dest), '.commanderd-baseline-'));
  try {
    const file = path.join(temp, 'report.json');
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    fs.renameSync(file, dest);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export async function runCli(
  args,
  { measureReport = measure, emit = (text) => process.stdout.write(text) } = {}
) {
  if (
    args.length &&
    (args.length !== 2 || args[0] !== '--write' || !args[1].trim() || args[1].startsWith('--'))
  )
    throw new Error('usage: bench-commanderd.mjs [--write <file>]');
  const report = await measureReport();
  emit(`${JSON.stringify(report, null, 2)}\n`);
  if (report.errors.length) return 1;
  assertCompleteBaseline(report);
  if (args.length) writeBaseline(report, args[1]);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2))
    .then((status) => {
      process.exitCode = status;
    })
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}
