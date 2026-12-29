import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { OpenAiTunnelRuntime } from '../../packages/ingress-openai-tunnel/src/runtime.mjs';
import { makeAdapterHarness, sha256File } from './helpers.mjs';

const CLI_BIN = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../packages/ingress-openai-tunnel/src/cli.mjs',
);

function writeExecutableScript(filePath, scriptSource) {
  fs.writeFileSync(filePath, scriptSource, { mode: 0o755 });
  return sha256File(filePath);
}

async function waitFor(predicate, timeoutMs = 5000, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return null;
}

test('managed-runtime startup failure cleans up auth header file and temp directory', async () => {
  const harness = await makeAdapterHarness({
    supervision: 'managed-runtime',
    omitStatusFile: true,
  });
  const rawToken = 'commander-managed-fail-token-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;

  const runtimeDir = path.join(harness.root, 'xdg-runtime');
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  const prevXdg = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtimeDir;
  try {
    const runtime = new OpenAiTunnelRuntime({ readyTimeoutMs: 150 });
    await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
    runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
    runtime._plan.env.FAKE_TUNNEL_NO_HEALTH = '1';

    assert.deepEqual(fs.readdirSync(runtimeDir), []);
    await assert.rejects(() => runtime.start(), /adapter not ready/);
    assert.equal(runtime.snapshot().state, 'failed');
    assert.equal(fs.existsSync(runtime._plan.auth_header_file), false);
    assert.deepEqual(fs.readdirSync(runtimeDir), []);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = prevXdg;
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('CLI read-only commands do not materialize auth header files or temp directories', async () => {
  const harness = await makeAdapterHarness({ omitStatusFile: true });
  const rawToken = 'commander-readonly-cli-token-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;
  fs.writeFileSync(harness.configPath, `${JSON.stringify(harness.config, null, 2)}\n`);

  const runtimeDir = path.join(harness.root, 'xdg-runtime');
  const stateHome = path.join(harness.root, 'xdg-state');
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });

  try {
    for (const cmd of ['status', 'health', 'ready', 'version']) {
      const res = spawnSync(process.execPath, [CLI_BIN, cmd, '--config', harness.configPath], {
        encoding: 'utf8',
        env: {
          ...process.env,
          XDG_RUNTIME_DIR: runtimeDir,
          XDG_STATE_HOME: stateHome,
        },
      });
      assert.equal(res.status, 0, `${cmd} failed: ${res.stderr}`);
      assert.equal(res.stdout.includes(rawToken), false);
      assert.equal(res.stderr.includes(rawToken), false);
      assert.deepEqual(fs.readdirSync(runtimeDir), [], `${cmd} leaked auth dir in XDG_RUNTIME_DIR`);
    }
  } finally {
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('CLI start and restart exit 1 with redacted error and remove auth header dir on managed-runtime failure', async () => {
  const harness = await makeAdapterHarness({
    supervision: 'managed-runtime',
    omitStatusFile: true,
  });
  const rawToken = 'commander-cli-managed-fail-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;

  const failingBin = path.join(harness.root, 'failing-tunnel-client.mjs');
  const failingSha = writeExecutableScript(
    failingBin,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('tunnel-client version 0.0.14\\n');
  process.exit(0);
}
if (args[0] === 'runtimes' && args[1] === '--help') {
  process.stdout.write('runtimes connect|status|stop\\n');
  process.exit(0);
}
if (args[0] === 'runtimes' && args[1] === 'connect') {
  process.stderr.write('connect failed with Bearer ${rawToken}\\n');
  process.exit(1);
}
process.exit(0);
`,
  );
  harness.adapter.binary_path = failingBin;
  harness.adapter.binary_sha256 = failingSha;
  fs.writeFileSync(harness.configPath, `${JSON.stringify(harness.config, null, 2)}\n`);

  const runtimeDir = path.join(harness.root, 'xdg-runtime');
  const stateHome = path.join(harness.root, 'xdg-state');
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });

  try {
    for (const cmd of ['start', 'restart']) {
      const res = spawnSync(process.execPath, [CLI_BIN, cmd, '--config', harness.configPath], {
        encoding: 'utf8',
        env: {
          ...process.env,
          XDG_RUNTIME_DIR: runtimeDir,
          XDG_STATE_HOME: stateHome,
        },
      });
      assert.equal(res.status, 1, `${cmd} should exit 1`);
      assert.match(res.stderr, /\[REDACTED\]/);
      assert.equal(res.stderr.includes(rawToken), false);
      assert.deepEqual(fs.readdirSync(runtimeDir), [], `${cmd} leaked auth dir`);
    }
  } finally {
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('CLI start handles early SIGTERM during readiness polling without leaking child or auth files', async () => {
  const harness = await makeAdapterHarness({ omitStatusFile: true });
  const rawToken = 'commander-cli-early-sigterm-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;

  const pidFile = path.join(harness.root, 'child.pid');
  const slowBin = path.join(harness.root, 'slow-tunnel-client.mjs');
  const slowSha = writeExecutableScript(
    slowBin,
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('tunnel-client version 0.0.14\\n');
  process.exit(0);
}
if (args[0] === 'runtimes' && args[1] === '--help') {
  process.stdout.write('runtimes connect|status|stop\\n');
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
setInterval(() => {}, 60_000);
`,
  );
  harness.adapter.binary_path = slowBin;
  harness.adapter.binary_sha256 = slowSha;
  fs.writeFileSync(harness.configPath, `${JSON.stringify(harness.config, null, 2)}\n`);

  const runtimeDir = path.join(harness.root, 'xdg-runtime');
  const stateHome = path.join(harness.root, 'xdg-state');
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });

  const cli = spawn(process.execPath, [CLI_BIN, 'start', '--config', harness.configPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      XDG_RUNTIME_DIR: runtimeDir,
      XDG_STATE_HOME: stateHome,
    },
  });
  let stdout = '';
  let stderr = '';
  cli.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  cli.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  try {
    const childPid = await waitFor(() => {
      if (!fs.existsSync(pidFile)) return null;
      const dirs = fs.readdirSync(runtimeDir);
      if (dirs.length === 0) return null;
      const parsed = Number(fs.readFileSync(pidFile, 'utf8').trim());
      return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    });
    assert.ok(childPid, `expected child tunnel to spawn and create auth dir; stderr=${stderr}`);

    cli.kill('SIGTERM');
    const exitCode = await new Promise((resolve) => {
      cli.once('exit', (code) => resolve(code));
    });
    assert.equal(exitCode, 0, `expected clean SIGTERM shutdown; stderr=${stderr}`);
    const events = stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.ok(events.some((ev) => ev.event === 'commander.ingress.stopped' && ev.signal === 'SIGTERM'));
    assert.equal(events.some((ev) => ev.event === 'commander.ingress.ready'), false);
    assert.deepEqual(fs.readdirSync(runtimeDir), []);
    assert.throws(() => process.kill(childPid, 0), /ESRCH/);
  } finally {
    if (cli.exitCode == null && !cli.killed) {
      cli.kill('SIGKILL');
    }
    if (fs.existsSync(pidFile)) {
      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('managed-runtime startup failure surfaces and persists redacted cleanup_error when auth file removal fails', async () => {
  const harness = await makeAdapterHarness({
    supervision: 'managed-runtime',
    omitStatusFile: true,
  });
  const rawToken = 'commander-cleanup-fail-token-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;

  const runtimeDir = path.join(harness.root, 'xdg-runtime');
  const stateHome = path.join(harness.root, 'xdg-state');
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });

  const prevXdg = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtimeDir;
  const stderrChunks = [];
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    stderrChunks.push(String(chunk));
    return origStderrWrite(chunk, ...rest);
  };
  try {
    const runtime = new OpenAiTunnelRuntime({
      readyTimeoutMs: 150,
      env: { ...process.env, XDG_RUNTIME_DIR: runtimeDir, XDG_STATE_HOME: stateHome },
    });
    await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
    runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
    runtime._plan.env.FAKE_TUNNEL_NO_HEALTH = '1';

    const origCleanup = runtime._plan.cleanupAuthHeaderFile;
    runtime._plan.cleanupAuthHeaderFile = () => {
      throw new Error(`EACCES removing auth file with ${rawToken}`);
    };
    try {
      let caught = null;
      try {
        await runtime.start();
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, 'expected runtime.start() to reject');
      assert.match(caught.message, /adapter not ready/);
      assert.ok(typeof caught.cleanup_error === 'string' && caught.cleanup_error.includes('EACCES'));
      assert.equal(caught.cleanup_error.includes(rawToken), false);
      assert.equal(runtime.snapshot().state, 'failed');
      assert.equal(runtime.snapshot().cleanup_error, caught.cleanup_error);

      const persisted = JSON.parse(fs.readFileSync(runtime.statusFilePath(), 'utf8'));
      assert.equal(persisted.cleanup_error, caught.cleanup_error);
      const logged = stderrChunks.join('');
      assert.ok(logged.includes('commander.ingress.auth_cleanup_failed'));
      assert.equal(logged.includes(rawToken), false);
    } finally {
      runtime._plan.cleanupAuthHeaderFile = origCleanup;
      origCleanup();
    }
  } finally {
    process.stderr.write = origStderrWrite;
    if (prevXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = prevXdg;
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('CLI SIGTERM during failed-startup cleanup still exits 1 and prints redacted startup error', async () => {
  const harness = await makeAdapterHarness({
    supervision: 'managed-runtime',
    omitStatusFile: true,
  });
  const rawToken = 'commander-signal-during-cleanup-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;

  const stopCountFile = path.join(harness.root, 'stop-count.txt');
  const stopStartedFile = path.join(harness.root, 'second-stop-started');
  const failingBin = path.join(harness.root, 'slow-stop-tunnel-client.mjs');
  const failingSha = writeExecutableScript(
    failingBin,
    `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('tunnel-client version 0.0.14\\n');
  process.exit(0);
}
if (args[0] === 'runtimes' && args[1] === '--help') {
  process.stdout.write('runtimes connect|status|stop\\n');
  process.exit(0);
}
if (args[0] === 'runtimes' && args[1] === 'connect') {
  process.stderr.write('connect failed with Bearer ${rawToken}\\n');
  process.exit(1);
}
if (args[0] === 'runtimes' && args[1] === 'stop') {
  const prev = fs.existsSync(${JSON.stringify(stopCountFile)})
    ? Number(fs.readFileSync(${JSON.stringify(stopCountFile)}, 'utf8').trim())
    : 0;
  const next = prev + 1;
  fs.writeFileSync(${JSON.stringify(stopCountFile)}, String(next));
  if (next >= 2) {
    fs.writeFileSync(${JSON.stringify(stopStartedFile)}, String(process.pid));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  process.exit(0);
}
process.exit(0);
`,
  );
  harness.adapter.binary_path = failingBin;
  harness.adapter.binary_sha256 = failingSha;
  fs.writeFileSync(harness.configPath, `${JSON.stringify(harness.config, null, 2)}\n`);

  const runtimeDir = path.join(harness.root, 'xdg-runtime');
  const stateHome = path.join(harness.root, 'xdg-state');
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });

  const cli = spawn(process.execPath, [CLI_BIN, 'start', '--config', harness.configPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      XDG_RUNTIME_DIR: runtimeDir,
      XDG_STATE_HOME: stateHome,
    },
  });
  let stdout = '';
  let stderr = '';
  cli.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  cli.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  try {
    const enteredStop = await waitFor(() => fs.existsSync(stopStartedFile), 5000, 10);
    assert.ok(enteredStop, `expected handleStartupError to invoke runtime.stop(); stderr=${stderr}`);

    cli.kill('SIGTERM');
    const exitCode = await new Promise((resolve) => {
      cli.once('exit', (code) => resolve(code));
    });
    assert.equal(exitCode, 1, `expected startup failure exit code 1, got ${exitCode}; stdout=${stdout}; stderr=${stderr}`);
    assert.match(stderr, /\[REDACTED\]/);
    assert.equal(stderr.includes(rawToken), false);
    assert.equal(stdout.includes('commander.ingress.stopped'), false);
    assert.deepEqual(fs.readdirSync(runtimeDir), []);
  } finally {
    if (cli.exitCode == null && !cli.killed) {
      cli.kill('SIGKILL');
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('runtime.stop() transitions to stopped and persists redacted cleanup_error when auth file removal fails', async () => {
  const harness = await makeAdapterHarness({ omitStatusFile: true });
  const rawToken = 'commander-stop-cleanup-fail-token-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;

  const runtimeDir = path.join(harness.root, 'xdg-runtime');
  const stateHome = path.join(harness.root, 'xdg-state');
  fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });

  const prevXdg = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtimeDir;
  const stderrChunks = [];
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk, ...rest) => {
    stderrChunks.push(String(chunk));
    return origStderrWrite(chunk, ...rest);
  };
  try {
    const runtime = new OpenAiTunnelRuntime({
      env: { ...process.env, XDG_RUNTIME_DIR: runtimeDir, XDG_STATE_HOME: stateHome },
    });
    await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
    runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
    await runtime.start();
    assert.equal(runtime.snapshot().state, 'running');

    const origCleanup = runtime._plan.cleanupAuthHeaderFile;
    runtime._plan.cleanupAuthHeaderFile = () => {
      throw new Error(`EPERM removing auth file with ${rawToken}`);
    };
    try {
      const snap = await runtime.stop();
      assert.equal(snap.state, 'stopped');
      assert.ok(typeof snap.cleanup_error === 'string' && snap.cleanup_error.includes('EPERM'));
      assert.equal(snap.cleanup_error.includes(rawToken), false);

      const persisted = JSON.parse(fs.readFileSync(runtime.statusFilePath(), 'utf8'));
      assert.equal(persisted.state, 'stopped');
      assert.equal(persisted.cleanup_error, snap.cleanup_error);

      const logged = stderrChunks.join('');
      assert.ok(logged.includes('commander.ingress.auth_cleanup_failed'));
      assert.equal(logged.includes(rawToken), false);
    } finally {
      runtime._plan.cleanupAuthHeaderFile = origCleanup;
      origCleanup();
    }
  } finally {
    process.stderr.write = origStderrWrite;
    if (prevXdg === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = prevXdg;
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('CLI stop terminates detached managed-runtime tunnel client without materializing auth header files', async () => {
  const harness = await makeAdapterHarness({
    supervision: 'managed-runtime',
    omitStatusFile: true,
  });
  let detached = null;
  try {
    const rawToken = 'commander-cli-managed-stop-token-0123456789abcdef';
    const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'gateway-bearer');
    fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
    harness.adapter.secrets.gateway_bearer_file = bearerFile;

    const managedPidFile = path.join(harness.root, 'managed.pid');
    const stopLogFile = path.join(harness.root, 'stop-called.txt');
    const managedBin = path.join(harness.root, 'managed-stop-tunnel-client.mjs');
    const managedSha = writeExecutableScript(
      managedBin,
      `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) {
  process.stdout.write('tunnel-client version 0.0.14\\n');
  process.exit(0);
}
if (args[0] === 'runtimes' && args[1] === '--help') {
  process.stdout.write('runtimes connect|status|stop\\n');
  process.exit(0);
}
if (args[0] === 'runtimes' && args[1] === 'stop') {
  fs.writeFileSync(${JSON.stringify(stopLogFile)}, args[2] || '');
  if (fs.existsSync(${JSON.stringify(managedPidFile)})) {
    const pid = Number(fs.readFileSync(${JSON.stringify(managedPidFile)}, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* already exited */
      }
    }
  }
  process.exit(0);
}
process.exit(0);
`,
    );
    harness.adapter.binary_path = managedBin;
    harness.adapter.binary_sha256 = managedSha;
    fs.writeFileSync(harness.configPath, `${JSON.stringify(harness.config, null, 2)}\n`);

    const runtimeDir = path.join(harness.root, 'xdg-runtime');
    const stateHome = path.join(harness.root, 'xdg-state');
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(stateHome, { recursive: true, mode: 0o700 });

    detached = spawn(
      process.execPath,
      ['-e', 'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 60_000);'],
      {
        detached: true,
        stdio: 'ignore',
      },
    );
    detached.unref();
    fs.writeFileSync(managedPidFile, String(detached.pid));

    process.kill(detached.pid, 0);
    const res = spawnSync(process.execPath, [CLI_BIN, 'stop', '--config', harness.configPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        XDG_RUNTIME_DIR: runtimeDir,
        XDG_STATE_HOME: stateHome,
      },
    });
    assert.equal(res.status, 0, `stop failed: ${res.stderr}`);
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.state, 'stopped');
    assert.equal(res.stdout.includes(rawToken), false);
    assert.equal(res.stderr.includes(rawToken), false);
    assert.equal(fs.existsSync(stopLogFile), true, 'CLI stop must invoke runtimes stop for managed runtimes');
    const exited = await waitFor(() => {
      try {
        process.kill(detached.pid, 0);
        return false;
      } catch (err) {
        return err?.code === 'ESRCH';
      }
    }, 3000, 25);
    assert.equal(exited, true, 'detached managed tunnel client must be stopped');
    assert.deepEqual(fs.readdirSync(runtimeDir), [], 'CLI stop must not materialize auth dirs');
  } finally {
    if (detached?.pid) {
      try {
        process.kill(detached.pid, 'SIGKILL');
      } catch {
        /* already exited */
      }
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});