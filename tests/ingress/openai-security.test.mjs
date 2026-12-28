import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { bearerAuthorized, bearerFromTokenFile } from '../../packages/gateway/src/auth.mjs';
import { validateOpenAiTunnelAdapter } from '../../packages/ingress-openai-tunnel/src/config.mjs';
import { buildProcessPlan } from '../../packages/ingress-openai-tunnel/src/process-plan.mjs';
import { OpenAiTunnelRuntime } from '../../packages/ingress-openai-tunnel/src/runtime.mjs';
import { loadAdapterSecrets } from '../../packages/ingress-openai-tunnel/src/secrets.mjs';
import { FAKE_BIN, makeAdapterHarness, reservePort, tunnelId } from './helpers.mjs';

function readFileWithMode(filePath) {
  const flags =
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(filePath, flags);
  try {
    const stat = fs.fstatSync(fd);
    assert.equal(stat.isFile(), true);
    return { mode: stat.mode & 0o777, text: fs.readFileSync(fd, 'utf8') };
  } finally {
    fs.closeSync(fd);
  }
}

test('adapter cannot bypass gateway policy or execute OS commands itself', async () => {
  const harness = await makeAdapterHarness();
  const secrets = loadAdapterSecrets(harness.adapter.secrets);
  const plan = buildProcessPlan({
    adapter: harness.adapter,
    secrets,
    useManagedRuntime: false,
    binaryPath: FAKE_BIN,
  });
  assert.equal(plan.argv[0], FAKE_BIN);
  assert.equal(plan.argv[1], 'run');
  assert.equal(plan.argv.includes('/bin/sh'), false);
  fs.rmSync(harness.root, { recursive: true, force: true });

  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-ingress-policy-'));
  const gw = createGateway({
    deviceId: 'dev_a',
    cwd,
    allowedDirectories: [cwd],
    host: '127.0.0.1',
  });
  const listening = await gw.listen();
  try {
    const init = await fetch(listening.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} },
      }),
    });
    const sessionId = init.headers.get('mcp-session-id');
    const denied = await fetch(listening.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'mcp-session-id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { command: 'true' },
        },
      }),
    });
    const body = await denied.json();
    assert.match(body.error.message, /device_id/);
  } finally {
    await gw.close();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('loopback only: public daemon bind and vendor remote stay forbidden', () => {
  assert.throws(
    () => createGateway({ deviceId: 'dev_a', cwd: os.tmpdir(), host: '0.0.0.0' }),
    /not loopback/,
  );
  assert.throws(
    () =>
      validateOpenAiTunnelAdapter({
        mcp_url: 'https://mcp.desktopcommander.app/mcp',
        binary_path: FAKE_BIN,
        binary_sha256: 'a'.repeat(64),
        health_listen_addr: '127.0.0.1:18792',
        secrets: { tunnel_id_file: '/tmp/a', api_key_file: '/tmp/b' },
      }),
    /loopback|mcp_url/,
  );
  assert.equal(tunnelId().startsWith('tunnel_'), true);
});

test('tunnel process plan formats Bearer Authorization header via 0600 file without leaking raw token', async () => {
  const harness = await makeAdapterHarness();
  const rawToken = 'commander-gateway-raw-token-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'commander-gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;
  let runtime = null;
  try {
    // Source token file remains raw and compatible with gateway auth.mjs.
    const configured = bearerFromTokenFile(fs.readFileSync(bearerFile, 'utf8'));
    assert.equal(configured, rawToken);

    const secrets = loadAdapterSecrets(harness.adapter.secrets);
    for (const useManagedRuntime of [false, true]) {
      const plan = buildProcessPlan({
        adapter: { ...harness.adapter, alias: 'commander-dev' },
        secrets,
        useManagedRuntime,
        binaryPath: FAKE_BIN,
      });
      assert.ok(plan.auth_header_file);
      assert.notEqual(plan.auth_header_file, bearerFile);
      assert.equal(fs.existsSync(plan.auth_header_file), false);

      // Raw token never appears in argv or env.
      assert.equal(plan.argv.join(' ').includes(rawToken), false);
      assert.equal(JSON.stringify(plan.env).includes(rawToken), false);

      if (useManagedRuntime) {
        assert.equal(plan.env.MCP_EXTRA_HEADERS, `Authorization: file:${plan.auth_header_file}`);
      } else {
        assert.ok(
          plan.argv.includes(`--mcp.extra-headers=Authorization: file:${plan.auth_header_file}`),
        );
      }

      plan.ensureAuthHeaderFile();
      const { mode, text } = readFileWithMode(plan.auth_header_file);
      assert.equal(mode, 0o600);
      const headerValue = text.trim();
      assert.equal(headerValue, `Bearer ${rawToken}`);
      assert.equal(bearerAuthorized(headerValue, configured), true);
      plan.cleanupAuthHeaderFile();
      assert.equal(fs.existsSync(plan.auth_header_file), false);
    }

    // Already-prefixed legacy files are not double-prefixed.
    const prefixedFile = path.join(path.dirname(bearerFile), 'prefixed-bearer');
    fs.writeFileSync(prefixedFile, `Bearer ${rawToken}\n`, { mode: 0o600 });
    const prefixedPlan = buildProcessPlan({
      adapter: harness.adapter,
      secrets: loadAdapterSecrets({ ...harness.adapter.secrets, gateway_bearer_file: prefixedFile }),
      useManagedRuntime: false,
      binaryPath: FAKE_BIN,
    });
    assert.equal(fs.existsSync(prefixedPlan.auth_header_file), false);
    prefixedPlan.ensureAuthHeaderFile();
    assert.equal(fs.readFileSync(prefixedPlan.auth_header_file, 'utf8').trim(), `Bearer ${rawToken}`);
    prefixedPlan.cleanupAuthHeaderFile();

    // Runtime load does not materialize the header file; start creates it, stop removes it, restart recreates it.
    runtime = new OpenAiTunnelRuntime();
    await runtime.load(harness.config, { platform: process.platform, arch: process.arch });
    runtime._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
    const headerPath = runtime._plan.auth_header_file;
    assert.equal(fs.existsSync(headerPath), false);
    try {
      await runtime.start();
      assert.equal(fs.existsSync(headerPath), true);
      await runtime.stop();
      assert.equal(fs.existsSync(headerPath), false);
      await runtime.restart();
      assert.equal(fs.existsSync(headerPath), true);
      assert.equal(fs.readFileSync(headerPath, 'utf8').trim(), `Bearer ${rawToken}`);
    } finally {
      await runtime.stop();
    }
    assert.equal(fs.existsSync(headerPath), false);
  } finally {
    if (runtime?.adapter) {
      await runtime.stop().catch(() => {});
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('tunnel process plan rejects invalid or escaping status_file and gateway_bearer_file paths', async () => {
  const harness = await makeAdapterHarness();
  const rawToken = 'commander-gateway-raw-token-0123456789abcdef';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'commander-gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  try {
    const baseSecrets = loadAdapterSecrets(harness.adapter.secrets);

    // Valid contained gateway_bearer_file without pre-loaded gateway_bearer succeeds lazily.
    const directFilePlan = buildProcessPlan({
      adapter: harness.adapter,
      secrets: { ...baseSecrets, gateway_bearer: null, gateway_bearer_file: bearerFile },
      useManagedRuntime: false,
      binaryPath: FAKE_BIN,
    });
    assert.equal(fs.existsSync(directFilePlan.auth_header_file), false);
    directFilePlan.ensureAuthHeaderFile();
    assert.equal(fs.readFileSync(directFilePlan.auth_header_file, 'utf8').trim(), `Bearer ${rawToken}`);
    directFilePlan.cleanupAuthHeaderFile();

    // Empty string gateway_bearer falls back to reading gateway_bearer_file.
    const emptyStringFallbackPlan = buildProcessPlan({
      adapter: harness.adapter,
      secrets: { ...baseSecrets, gateway_bearer: '', gateway_bearer_file: bearerFile },
      useManagedRuntime: false,
      binaryPath: FAKE_BIN,
    });
    assert.equal(fs.existsSync(emptyStringFallbackPlan.auth_header_file), false);
    emptyStringFallbackPlan.ensureAuthHeaderFile();
    assert.equal(
      fs.readFileSync(emptyStringFallbackPlan.auth_header_file, 'utf8').trim(),
      `Bearer ${rawToken}`,
    );
    emptyStringFallbackPlan.cleanupAuthHeaderFile();

    // Reject NUL bytes, path traversal segments, and paths outside allowed roots.
    for (const badStatus of [
      `${harness.statusFile}\0.json`,
      `${harness.root}/../escape/status.json`,
      '/etc/chefgroep-commander-status.json',
    ]) {
      assert.throws(
        () =>
          buildProcessPlan({
            adapter: { ...harness.adapter, status_file: badStatus },
            secrets: { ...baseSecrets, gateway_bearer: rawToken },
            useManagedRuntime: false,
            binaryPath: FAKE_BIN,
          }),
        /adapter\.status_file/,
        badStatus,
      );
    }

    for (const badBearer of [
      `${bearerFile}\0`,
      `${harness.root}/../escape/bearer`,
      '/etc/passwd',
    ]) {
      assert.throws(
        () =>
          buildProcessPlan({
            adapter: harness.adapter,
            secrets: { ...baseSecrets, gateway_bearer: null, gateway_bearer_file: badBearer },
            useManagedRuntime: false,
            binaryPath: FAKE_BIN,
          }),
        /secrets\.gateway_bearer_file/,
        badBearer,
      );
    }
  } finally {
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('tunnel process plan cleans up auth header file and temp dir when plan building throws', async () => {
  const harness = await makeAdapterHarness();
  const rawToken = 'commander-gateway-raw-token-0123456789abcdef';
  const baseSecrets = loadAdapterSecrets(harness.adapter.secrets);
  const previousXdgRuntimeDir = process.env.XDG_RUNTIME_DIR;
  try {
    // When status_file is set, a secret-leak throw must remove the written header file.
    const safeId = String(harness.adapter.id || 'default').replace(/[^A-Za-z0-9._-]/g, '_');
    const statusDir = path.dirname(harness.statusFile);
    assert.throws(
      () =>
        buildProcessPlan({
          adapter: {
            ...harness.adapter,
            mcp_url: `http://127.0.0.1:18791/mcp?leak=${baseSecrets.api_key}`,
          },
          secrets: { ...baseSecrets, gateway_bearer: rawToken },
          useManagedRuntime: false,
          binaryPath: FAKE_BIN,
        }),
      /secret leaked into argv/,
    );
    const leakedStatusHeaders = fs
      .readdirSync(statusDir)
      .filter((name) => name.startsWith(`.gateway-auth-header-${safeId}`));
    assert.deepEqual(leakedStatusHeaders, []);

    // When status_file is absent, a secret-leak throw must remove both the header file and mkdtemp dir.
    const runtimeDir = path.join(harness.root, 'xdg-runtime');
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    process.env.XDG_RUNTIME_DIR = runtimeDir;
    const adapterWithoutStatus = { ...harness.adapter };
    delete adapterWithoutStatus.status_file;
    assert.throws(
      () =>
        buildProcessPlan({
          adapter: {
            ...adapterWithoutStatus,
            mcp_url: `http://127.0.0.1:18791/mcp?leak=${baseSecrets.api_key}`,
          },
          secrets: { ...baseSecrets, gateway_bearer: rawToken },
          useManagedRuntime: false,
          binaryPath: FAKE_BIN,
        }),
      /secret leaked into argv/,
    );
    assert.deepEqual(fs.readdirSync(runtimeDir), []);

    // When status_file is absent, buildProcessPlan creates no dir until ensureAuthHeaderFile() runs,
    // and ensureAuthHeaderFile() refuses to follow a pre-planted symlink at the leaf directory.
    const lazyPlan = buildProcessPlan({
      adapter: adapterWithoutStatus,
      secrets: { ...baseSecrets, gateway_bearer: rawToken },
      useManagedRuntime: false,
      binaryPath: FAKE_BIN,
    });
    assert.deepEqual(fs.readdirSync(runtimeDir), []);
    const decoyDir = path.join(harness.root, 'decoy');
    fs.mkdirSync(decoyDir, { mode: 0o700 });
    fs.symlinkSync(decoyDir, path.dirname(lazyPlan.auth_header_file));
    assert.throws(() => lazyPlan.ensureAuthHeaderFile(), /non-symlink directory/);
    assert.deepEqual(fs.readdirSync(decoyDir), []);
    fs.unlinkSync(path.dirname(lazyPlan.auth_header_file));
    lazyPlan.ensureAuthHeaderFile();
    assert.equal(fs.statSync(path.dirname(lazyPlan.auth_header_file)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(lazyPlan.auth_header_file).mode & 0o777, 0o600);
    lazyPlan.cleanupAuthHeaderFile();
    assert.deepEqual(fs.readdirSync(runtimeDir), []);
  } finally {
    if (previousXdgRuntimeDir === undefined) {
      delete process.env.XDG_RUNTIME_DIR;
    } else {
      process.env.XDG_RUNTIME_DIR = previousXdgRuntimeDir;
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('concurrent runtimes sharing adapter ID and status_file dir get distinct auth-header files', async () => {
  const harness = await makeAdapterHarness();
  const rawToken = 'commander-gateway-raw-token-concurrent-0123456789';
  const bearerFile = path.join(path.dirname(harness.adapter.secrets.api_key_file), 'commander-gateway-bearer');
  fs.writeFileSync(bearerFile, `${rawToken}\n`, { mode: 0o600 });
  harness.adapter.secrets.gateway_bearer_file = bearerFile;

  const secondPort = await reservePort();
  const secondStateDir = path.join(harness.root, 'fake-state-2');
  fs.mkdirSync(secondStateDir);
  const secondConfig = {
    adapters: [
      {
        ...harness.adapter,
        health_listen_addr: `127.0.0.1:${secondPort}`,
        secrets: { ...harness.adapter.secrets },
      },
    ],
  };

  const runtimeA = new OpenAiTunnelRuntime();
  const runtimeB = new OpenAiTunnelRuntime();
  try {
    await runtimeA.load(harness.config, { platform: process.platform, arch: process.arch });
    await runtimeB.load(secondConfig, { platform: process.platform, arch: process.arch });
    runtimeA._plan.env.FAKE_TUNNEL_STATE_DIR = harness.stateDir;
    runtimeB._plan.env.FAKE_TUNNEL_STATE_DIR = secondStateDir;

    const headerA = runtimeA._plan.auth_header_file;
    const headerB = runtimeB._plan.auth_header_file;
    assert.ok(headerA);
    assert.ok(headerB);
    assert.equal(path.dirname(headerA), path.dirname(harness.statusFile));
    assert.equal(path.dirname(headerB), path.dirname(harness.statusFile));
    assert.notEqual(headerA, headerB);
    assert.equal(fs.existsSync(headerA), false);
    assert.equal(fs.existsSync(headerB), false);

    await runtimeA.start();
    await runtimeB.start();
    assert.equal(fs.existsSync(headerA), true);
    assert.equal(fs.existsSync(headerB), true);

    // Stopping runtimeA removes only its own auth-header file; runtimeB's file stays intact.
    await runtimeA.stop();
    assert.equal(fs.existsSync(headerA), false);
    assert.equal(fs.existsSync(headerB), true);
    assert.equal(fs.readFileSync(headerB, 'utf8').trim(), `Bearer ${rawToken}`);

    // Stopping runtimeB removes its own auth-header file.
    await runtimeB.stop();
    assert.equal(fs.existsSync(headerB), false);
  } finally {
    if (runtimeA.adapter) {
      await runtimeA.stop().catch(() => {});
    }
    if (runtimeB.adapter) {
      await runtimeB.stop().catch(() => {});
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});

test('ensureAuthHeaderFile cleans up stale auth-header files from dead PIDs without removing live-PID files', async () => {
  const harness = await makeAdapterHarness();
  const rawToken = 'commander-gateway-raw-token-stale-cleanup-012345';
  const baseSecrets = loadAdapterSecrets(harness.adapter.secrets);
  const statusDir = path.dirname(harness.statusFile);
  fs.mkdirSync(statusDir, { recursive: true, mode: 0o700 });
  const safeId = String(harness.adapter.id || 'default').replace(/[^A-Za-z0-9._-]/g, '_');

  const deadChild = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  const deadPid = deadChild.pid;
  assert.ok(Number.isInteger(deadPid) && deadPid > 0);

  const liveChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  });
  const livePid = liveChild.pid;
  assert.ok(Number.isInteger(livePid) && livePid > 0);

  let plan = null;
  try {
    const staleHeader = path.join(statusDir, `.gateway-auth-header-${safeId}-${deadPid}-deadbeef0001`);
    const staleTemp = path.join(statusDir, `.gateway-auth-header.${deadPid}.deadbeef0002.tmp`);
    const liveOtherPidHeader = path.join(statusDir, `.gateway-auth-header-${safeId}-${livePid}-112233445566`);
    const liveSelfPidHeader = path.join(statusDir, `.gateway-auth-header-${safeId}-${process.pid}-aabbccddeeff`);
    const otherAdapterHeader = path.join(statusDir, `.gateway-auth-header-other-adapter-${deadPid}-deadbeef0003`);
    const unrelatedFile = path.join(statusDir, 'status.json');

    for (const file of [
      staleHeader,
      staleTemp,
      liveOtherPidHeader,
      liveSelfPidHeader,
      otherAdapterHeader,
      unrelatedFile,
    ]) {
      fs.writeFileSync(file, 'Bearer stale-secret\n', { mode: 0o600 });
    }

    plan = buildProcessPlan({
      adapter: harness.adapter,
      secrets: { ...baseSecrets, gateway_bearer: rawToken },
      useManagedRuntime: false,
      binaryPath: FAKE_BIN,
    });

    // buildProcessPlan() is side-effect-free on disk until ensureAuthHeaderFile() runs.
    assert.equal(fs.existsSync(plan.auth_header_file), false);
    assert.equal(fs.existsSync(staleHeader), true);

    plan.ensureAuthHeaderFile();

    // Dead-PID header and temp files for this adapter are removed.
    assert.equal(fs.existsSync(staleHeader), false);
    assert.equal(fs.existsSync(staleTemp), false);

    // Live-PID files, other adapter files, unrelated files, and the newly created file remain intact.
    assert.equal(fs.existsSync(liveOtherPidHeader), true);
    assert.equal(fs.existsSync(liveSelfPidHeader), true);
    assert.equal(fs.existsSync(otherAdapterHeader), true);
    assert.equal(fs.existsSync(unrelatedFile), true);
    assert.equal(fs.existsSync(plan.auth_header_file), true);
    assert.equal(fs.readFileSync(plan.auth_header_file, 'utf8').trim(), `Bearer ${rawToken}`);
  } finally {
    plan?.cleanupAuthHeaderFile?.();
    if (liveChild.exitCode == null && !liveChild.killed) {
      liveChild.kill('SIGKILL');
    }
    fs.rmSync(harness.root, { recursive: true, force: true });
  }
});
