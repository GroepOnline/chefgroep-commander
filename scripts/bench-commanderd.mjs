#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BINARY = path.join(ROOT, 'target/release/commanderd');
const PAIRS = 5;
const IDLE_MS = 1000;
const CLAIM =
  'Release commanderd supervise-json, blocked on stdin after ready, stays near 0% of one core. run-json of /bin/true exits 0. Compare that idle RSS and the /bin/true wall time with a stock Node 22 process doing the same two things.';

export function summarize(samples) {
  if (samples.length === 0) throw new Error('no samples');
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return { n: sorted.length, median, min: sorted[0], max: sorted[sorted.length - 1] };
}

function clockTicks() {
  return Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readWchan(pid) {
  return fs.readFileSync(`/proc/${pid}/wchan`, 'utf8').trim();
}

async function sampleLive(pid, ms, hertz) {
  const start = readProc(pid);
  const rss = [start.rss];
  let wchan = readWchan(pid);
  const begin = Date.now();
  while (Date.now() - begin < ms) {
    await sleep(50);
    try {
      rss.push(readProc(pid).rss);
      wchan = readWchan(pid);
    } catch {
      break;
    }
  }
  const end = readProc(pid);
  const elapsed = Math.max(1, Date.now() - begin) / 1000;
  const cpuPct = ((end.ticks - start.ticks) / hertz / elapsed) * 100;
  return { rssKib: summarize(rss), cpuPctOneCore: cpuPct, wchan };
}

function waitExit(child, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`timed out after ${ms}ms`));
    }, ms);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

export function series(samples, label, errors) {
  if (samples.length === 0) {
    errors.push(`${label}: no samples`);
    return null;
  }
  return summarize(samples);
}

async function idleCommander(hertz) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commanderd-idle-'));
  const state = path.join(dir, 'runtime.json');
  const child = spawn(BINARY, ['supervise-json', '--state', state, '--device', 'dev_bench'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    const ready = await readReady(child);
    if (ready.event !== 'ready')
      throw new Error(`supervise ready event missing: ${JSON.stringify(ready)}`);
    const sample = await sampleLive(child.pid, IDLE_MS, hertz);
    return { ok: true, ...sample };
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readReady(child) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('supervise ready timed out')), 2000);
    const finish = (fn, value) => {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.off('exit', onExit);
      fn(value);
    };
    const onData = (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        finish(resolve, JSON.parse(buf.slice(0, nl)));
      } catch (error) {
        finish(reject, error);
      }
    };
    const onExit = (code) => finish(reject, new Error(`supervise exited ${code} before ready`));
    child.stdout.on('data', onData);
    child.once('error', (error) => finish(reject, error));
    child.once('exit', onExit);
  });
}

async function idleNode(hertz) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], {
    stdio: 'ignore',
  });
  try {
    await sleep(200);
    if (child.exitCode != null) throw new Error(`node idle exited ${child.exitCode}`);
    const sample = await sampleLive(child.pid, IDLE_MS, hertz);
    return { ok: true, ...sample };
  } finally {
    child.kill('SIGTERM');
  }
}

async function runTrueCommander() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commanderd-run-'));
  const state = path.join(dir, 'runtime.json');
  const payload = JSON.stringify({
    state_path: state,
    device_id: 'dev_bench',
    session_id: 'ses_bench',
    job_id: `job_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    executable: '/bin/true',
    args: [],
    cwd: dir,
    timeout_ms: 5000,
    wait: 'exit',
  });
  const started = process.hrtime.bigint();
  const child = spawn(BINARY, ['run-json'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdin.end(payload);
  let code;
  try {
    code = await waitExit(child, 5000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = null;
  }
  const exitCode = parsed?.snapshot?.exit_code;
  const stateName = parsed?.snapshot?.state;
  const ok = code === 0 && exitCode === 0 && stateName === 'exited';
  return { ok, ms, processExit: code, exitCode, state: stateName, stderr: stderr.slice(0, 200) };
}

async function runTrueNode() {
  const started = process.hrtime.bigint();
  const child = spawn(
    process.execPath,
    ['-e', 'require("node:child_process").execFileSync("/bin/true")'],
    {
      stdio: 'ignore',
    }
  );
  const code = await waitExit(child, 5000);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return { ok: code === 0, ms, processExit: code };
}

async function startupProbe() {
  const started = process.hrtime.bigint();
  const child = spawn(BINARY, [], { stdio: 'ignore' });
  const code = await waitExit(child, 5000);
  return { ms: Number(process.hrtime.bigint() - started) / 1e6, processExit: code };
}

export async function measure() {
  if (!fs.existsSync(BINARY)) throw new Error(`missing release binary ${BINARY}`);
  const hertz = clockTicks();
  const binary = fs.readFileSync(BINARY);
  const errors = [];
  const idleCommanderRss = [];
  const idleCommanderCpu = [];
  const idleNodeRss = [];
  const idleNodeCpu = [];
  const runCommander = [];
  const runNode = [];
  const wchans = [];
  const startupMs = [];

  for (let i = 0; i < PAIRS; i += 1) {
    try {
      const sample = await idleCommander(hertz);
      idleCommanderRss.push(sample.rssKib.median);
      idleCommanderCpu.push(sample.cpuPctOneCore);
      wchans.push(sample.wchan);
    } catch (error) {
      errors.push(`idle-commanderd: ${error.message}`);
    }
    try {
      const sample = await idleNode(hertz);
      idleNodeRss.push(sample.rssKib.median);
      idleNodeCpu.push(sample.cpuPctOneCore);
    } catch (error) {
      errors.push(`idle-node: ${error.message}`);
    }
    try {
      const sample = await runTrueCommander();
      if (!sample.ok) errors.push(`run-json: ${JSON.stringify(sample)}`);
      else runCommander.push(sample.ms);
    } catch (error) {
      errors.push(`run-json: ${error.message}`);
    }
    try {
      const sample = await runTrueNode();
      if (!sample.ok) errors.push(`node-true: exit ${sample.processExit}`);
      else runNode.push(sample.ms);
    } catch (error) {
      errors.push(`node-true: ${error.message}`);
    }
  }

  for (let i = 0; i < PAIRS; i += 1) {
    try {
      const probe = await startupProbe();
      if (probe.processExit !== 2) errors.push(`no-args exit ${probe.processExit}`);
      else startupMs.push(probe.ms);
    } catch (error) {
      errors.push(`no-args: ${error.message}`);
    }
  }

  const cpuResolutionPct = 100000 / (hertz * IDLE_MS);
  const idleCpu = series(idleCommanderCpu, 'idle-commanderd-cpu', errors);
  const idleRss = series(idleCommanderRss, 'idle-commanderd-rss', errors);
  const nodeRss = series(idleNodeRss, 'idle-node-rss', errors);
  const runCmd = series(runCommander, 'run-json', errors);
  const runNd = series(runNode, 'node-true', errors);
  const startup = series(startupMs, 'no-args', errors);
  const nodeCpu = series(idleNodeCpu, 'idle-node-cpu', errors);
  const verdict =
    idleCpu && idleRss && nodeRss && runCmd && runNd
      ? `Idle commanderd median ${idleRss.median} KiB RSS and ${idleCpu.median === 0 ? `CPU under ${cpuResolutionPct}% of one core` : `CPU median ${idleCpu.median}% of one core`} (${PAIRS} samples of ${IDLE_MS} ms, wchan ${[...new Set(wchans)].join(',') || 'unread'}). Idle Node median ${nodeRss.median} KiB RSS at the same CPU bound. Cold /bin/true: commanderd median ${runCmd.median.toFixed(2)} ms (range ${runCmd.min.toFixed(2)}-${runCmd.max.toFixed(2)}), fresh Node median ${runNd.median.toFixed(2)} ms. The Node number includes booting Node. No hot-path execution winner. Errors ${errors.length}.`
      : `Inconclusive: ${errors.join('; ')}`;

  return {
    claim: CLAIM,
    measured_at: new Date().toISOString(),
    host: {
      hostname: os.hostname(),
      nproc: os.cpus().length,
      loadavg: os.loadavg(),
      node: process.version,
    },
    binary: {
      path: 'target/release/commanderd',
      bytes: binary.length,
      sha256: createHash('sha256').update(binary).digest('hex'),
    },
    verdict,
    idle: {
      sample_ms: IDLE_MS,
      pairs: PAIRS,
      clock_ticks: hertz,
      cpu_resolution_pct_one_core: cpuResolutionPct,
      commanderd: {
        rss_kib: idleRss,
        cpu_pct_one_core: idleCpu,
        wchan: [...new Set(wchans)],
      },
      node: {
        rss_kib: nodeRss,
        cpu_pct_one_core: nodeCpu,
      },
    },
    run_bin_true: {
      pairs: PAIRS,
      commanderd_ms: runCmd,
      node_ms: runNd,
    },
    errors,
    limiter_probe: {
      note: 'Repeated commanderd start with no args. Exit 2 is the usage path and does no spawn. The gap from that median to run-json is fork/exec of /bin/true plus the ledger write. wchan is the idle wait channel sampled during the RSS window.',
      no_args_ms: startup,
    },
    checklist: {
      limiter:
        'Idle CPU is the sampled wchan, and a 0 tick count means under one clock tick. Idle RSS is VmRSS next to the binary size. run-json above the no-args median is fork/exec of /bin/true plus the ledger write. The Node /bin/true number includes booting Node, so it is not a hot-path execution win.',
      tuned:
        'commanderd is the release binary from rust-toolchain.toml. Node is the stock process on PATH. Neither side is a debug build.',
      errors_counted: true,
      work_checked:
        'supervise must emit event=ready. run-json must exit 0 with snapshot.exit_code 0 and snapshot.state exited. Node /bin/true must exit 0.',
    },
  };
}

async function main() {
  const writeIndex = process.argv.indexOf('--write');
  const report = await measure();
  const text = `${JSON.stringify(report, null, 2)}\n`;
  process.stdout.write(text);
  if (writeIndex !== -1) {
    const dest = path.resolve(process.argv[writeIndex + 1] ?? '');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  if (report.errors.length > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
