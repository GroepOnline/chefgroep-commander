import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  loadTunnelClientLock,
  selectArtifact,
  hostPlatformArch,
  DEFAULT_LOCK,
  FLEET_FLAVOR,
  PINNED_TAG,
  PINNED_SOURCE_COMMIT,
} from '../../packages/ingress-openai-tunnel/src/lock.mjs';
import {
  verifyPinnedBinary,
  verifyChecksum,
  sha256File,
  binarySupportsRuntimes,
} from '../../packages/ingress-openai-tunnel/src/binary.mjs';
import { validateOpenAiTunnelAdapter, parseMcpUrl } from '../../packages/ingress-openai-tunnel/src/config.mjs';
import { loadAdapterSecrets } from '../../packages/ingress-openai-tunnel/src/secrets.mjs';
import { redactAdapterText } from '../../packages/ingress-openai-tunnel/src/redact.mjs';
import { translateIngressPrincipal } from '../../packages/ingress-openai-tunnel/src/principal.mjs';
import { buildProcessPlan, computeBackoff } from '../../packages/ingress-openai-tunnel/src/process-plan.mjs';
import { planPinnedInstall } from '../../packages/ingress-openai-tunnel/src/install-pinned.mjs';
import { FAKE_BIN, makeAdapterHarness, sha256File as harnessHash, tunnelId } from './helpers.mjs';

test('lockfile pins exact v0.0.14 and never latest', () => {
  const lock = loadTunnelClientLock();
  assert.equal(lock.path, DEFAULT_LOCK);
  assert.equal(lock.schema, 'chefgroep-commander.openai-tunnel-client.lock/v1');
  assert.equal(lock.release.tag, PINNED_TAG);
  assert.equal(lock.release.version, '0.0.14');
  assert.equal(lock.release.source_commit, PINNED_SOURCE_COMMIT);
  assert.equal(lock.tag, 'v0.0.14');
  assert.equal(lock.version, '0.0.14');
  assert.equal(lock.fleet.chosen_flavor, FLEET_FLAVOR);
  assert.deepEqual([...lock.fleet.required_triples].sort(), ['linux-amd64', 'linux-arm64']);
  assert.equal(lock.artifacts.checksum_manifest.sha256, '3c09650be77841e72747951f415b7be32b01be46ca7f534d873fe162c1fb6887');
  assert.equal(fs.existsSync(path.resolve('packages/ingress-openai-tunnel/tunnel-client.lock.json')), false);
  for (const artifact of lock.artifacts.fleet_runtime) {
    assert.match(artifact.sha256, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(artifact.url, /\/latest\//);
    assert.match(artifact.url, /\/v0\.0\.14\//);
    assert.equal(artifact.flavor, 'tunnel-client-runtime');
    assert.equal(artifact.os, 'linux');
  }
  const linuxAmd64 = selectArtifact(lock, { platform: 'linux', arch: 'x64', flavor: 'runtime' });
  assert.equal(linuxAmd64.sha256, '29d29cf860ada54e4d3c82c715f4fbfcff2abcdc2584c0fc26431308dfa2505b');
  assert.equal(linuxAmd64.flavor, 'tunnel-client-runtime');
  const linuxArm64 = selectArtifact(lock, { platform: 'linux', arch: 'arm64' });
  assert.equal(linuxArm64.sha256, '7a4a6a4eb995c175aa0243434ff79ae9e4c2675d1c25e0d983622c48098159fb');
  assert.equal(hostPlatformArch('linux', 'arm64').id, 'linux-arm64');
  const plan = planPinnedInstall({ lock, platform: 'linux', arch: 'x64' });
  assert.equal(plan.tag, 'v0.0.14');
  assert.equal(plan.source_commit, PINNED_SOURCE_COMMIT);
  assert.equal(plan.artifact.url.includes('/latest/'), false);
  assert.throws(
    () => selectArtifact(lock, { platform: 'darwin', arch: 'arm64' }),
    (err) => err.code === 'ARCH_UNSUPPORTED',
  );
  assert.throws(
    () => selectArtifact(lock, { platform: 'win32', arch: 'x64' }),
    (err) => err.code === 'ARCH_UNSUPPORTED',
  );
  assert.throws(
    () => selectArtifact(lock, { platform: 'linux', arch: 'x64', flavor: 'full' }),
    (err) => err.code === 'FLAVOR_REJECTED',
  );
  assert.throws(
    () => selectArtifact(lock, { platform: 'linux', arch: 'x64', flavor: 'tunnel-client-runtime-cloudflared' }),
    (err) => err.code === 'FLAVOR_REJECTED',
  );
});

test('pinned installer dry-run works through a symlinked current release', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-tunnel-current-'));
  try {
    const current = path.join(temp, 'current');
    fs.symlinkSync(path.resolve('.'), current, 'dir');
    const cli = path.join(current, 'packages/ingress-openai-tunnel/src/install-pinned.mjs');
    const result = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const dryRun = JSON.parse(result.stdout);
    assert.equal(dryRun.applied, false);
    assert.equal(dryRun.tag, PINNED_TAG);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('importing the pinned installer with unrelated argv does not execute or throw', () => {
  const imported = spawnSync(process.execPath, [
    '--input-type=module', '-e', "await import('./packages/ingress-openai-tunnel/src/install-pinned.mjs')",
    'not-an-existing-script-file',
  ], { encoding: 'utf8' });
  assert.equal(imported.status, 0, imported.stderr || imported.stdout);
  assert.equal(imported.stdout, '');
});

test('missing/wrong binary, checksum, version and arch fail closed', () => {
  const lock = loadTunnelClientLock();
  fs.chmodSync(FAKE_BIN, 0o755);
  const good = harnessHash(FAKE_BIN);
  assert.throws(
    () =>
      verifyPinnedBinary({
        binaryPath: path.join(os.tmpdir(), 'missing-tunnel-client'),
        lock,
        binarySha256: good,
        platform: 'linux',
        arch: 'x64',
      }),
    /binary is missing/,
  );
  assert.throws(
    () => verifyChecksum(FAKE_BIN, 'b'.repeat(64)),
    (err) => err.code === 'CHECKSUM_MISMATCH',
  );
  assert.throws(
    () =>
      verifyPinnedBinary({
        binaryPath: FAKE_BIN,
        lock,
        binarySha256: good,
        platform: 'linux',
        arch: 'ia32',
      }),
    /ARCH_UNSUPPORTED|unsupported platform/,
  );
  const wrongVersion = spawnSync(FAKE_BIN, ['--version'], {
    encoding: 'utf8',
    env: { ...process.env, FAKE_TUNNEL_VERSION: '9.9.9' },
  });
  assert.match(wrongVersion.stdout, /9\.9\.9/);
  assert.throws(
    () =>
      verifyPinnedBinary({
        binaryPath: FAKE_BIN,
        lock,
        binarySha256: good,
        platform: process.platform,
        arch: process.arch,
        spawnImpl: () => ({ status: 0, stdout: 'tunnel-client version 9.9.9\n', stderr: '' }),
      }),
    (err) => err.code === 'VERSION_MISMATCH',
  );
  const verified = verifyPinnedBinary({
    binaryPath: FAKE_BIN,
    lock,
    binarySha256: good,
    platform: process.platform,
    arch: process.arch,
  });
  assert.equal(verified.version, '0.0.14');
  assert.equal(binarySupportsRuntimes(FAKE_BIN), true);
  assert.equal(sha256File(FAKE_BIN), good);
});

test('mcp url and health bind refuse public interfaces', () => {
  assert.throws(() => parseMcpUrl('http://0.0.0.0:18791/mcp'), /must not bind a public interface|must be loopback/);
  assert.throws(
    () =>
      validateOpenAiTunnelAdapter({
        id: 'chatgpt-secure-mcp',
        type: 'openai-secure-mcp-tunnel',
        mcp_url: 'http://127.0.0.1:18791/mcp',
        binary_path: FAKE_BIN,
        binary_sha256: 'a'.repeat(64),
        health_listen_addr: '0.0.0.0:18792',
        secrets: { tunnel_id_file: '/tmp/a', api_key_file: '/tmp/b' },
      }),
    /public interface|loopback/,
  );
  assert.throws(
    () =>
      validateOpenAiTunnelAdapter({
        mcp_url: 'http://127.0.0.1:18791/mcp',
        binary_path: FAKE_BIN,
        binary_sha256: 'a'.repeat(64),
        mcp_command: 'bash -lc whoami',
        secrets: { tunnel_id_file: '/tmp/a', api_key_file: '/tmp/b' },
      }),
    /PARALLEL_MCP_FORBIDDEN|second catalog/,
  );
  assert.throws(
    () =>
      validateOpenAiTunnelAdapter({
        mcp_url: 'http://127.0.0.1:18791/mcp',
        binary_path: FAKE_BIN,
        binary_sha256: 'a'.repeat(64),
        flavor: 'full',
        secrets: { tunnel_id_file: '/tmp/a', api_key_file: '/tmp/b' },
      }),
    (err) => err.code === 'FLAVOR_REJECTED',
  );
});

test('adapter alias must be an argv-safe slug for managed-runtime commands', () => {
  const base = {
    id: 'chatgpt-secure-mcp',
    type: 'openai-secure-mcp-tunnel',
    mcp_url: 'http://127.0.0.1:18791/mcp',
    binary_path: FAKE_BIN,
    binary_sha256: 'a'.repeat(64),
    secrets: { tunnel_id_file: '/tmp/a', api_key_file: '/tmp/b' },
  };
  assert.equal(validateOpenAiTunnelAdapter(base).alias, 'chatgpt-secure-mcp');
  assert.equal(validateOpenAiTunnelAdapter({ ...base, alias: 'custom-alias' }).alias, 'custom-alias');
  assert.equal(validateOpenAiTunnelAdapter({ ...base, alias: 'rt_01' }).alias, 'rt_01');
  // Anything argv-flag-shaped, empty-after-trim, or containing option/path
  // characters must fail closed instead of becoming a tunnel-client flag.
  for (const bad of ['--help', '-x', '--config=/etc/passwd', 'with space', 'a/b', 'UPPER', '../escape']) {
    assert.throws(
      () => validateOpenAiTunnelAdapter({ ...base, alias: bad }),
      (err) => err.code === 'INVALID_ALIAS',
      `alias ${JSON.stringify(bad)} must be rejected`,
    );
  }
});

test('health listen port 0 is rejected instead of never becoming ready', () => {
  assert.throws(
    () =>
      validateOpenAiTunnelAdapter({
        id: 'chatgpt-secure-mcp',
        type: 'openai-secure-mcp-tunnel',
        mcp_url: 'http://127.0.0.1:18791/mcp',
        binary_path: FAKE_BIN,
        binary_sha256: 'a'.repeat(64),
        health_listen_addr: '127.0.0.1:0',
        secrets: { tunnel_id_file: '/tmp/a', api_key_file: '/tmp/b' },
      }),
    (err) => err.code === 'INVALID_LISTEN',
  );
});

test('secrets load from files, reject admin key, and redact errors', async () => {
  const harness = await makeAdapterHarness();
  const secrets = loadAdapterSecrets(harness.adapter.secrets);
  assert.equal(secrets.tunnel_id, tunnelId());
  assert.equal(secrets.api_key, harness.apiKey);
  const text = redactAdapterText(
    `failed CONTROL_PLANE_API_KEY=${harness.apiKey} Bearer ${harness.apiKey}`,
    [harness.apiKey],
  );
  assert.doesNotMatch(text, /sk-test/);
  assert.match(text, /\[REDACTED\]/);
  await fs.promises.rm(harness.root, { recursive: true, force: true });
});

test('process plan keeps secrets out of argv and maps principal at the edge', async () => {
  const harness = await makeAdapterHarness();
  const secrets = loadAdapterSecrets(harness.adapter.secrets);
  const plan = buildProcessPlan({
    adapter: { ...harness.adapter, id: harness.adapter.id },
    secrets,
    useManagedRuntime: false,
    binaryPath: FAKE_BIN,
  });
  const joined = plan.argv.join(' ');
  assert.ok(plan.argv.includes('run'));
  assert.match(joined, /--control-plane\.api-key=file:/);
  assert.doesNotMatch(joined, /sk-test/);
  assert.equal(plan.env.OPENAI_ADMIN_KEY, undefined);
  assert.equal(plan.env.CONTROL_PLANE_API_KEY, undefined);
  assert.equal(plan.env.CONTROL_PLANE_TUNNEL_ID, tunnelId());
  assert.equal(plan.mcp_url, harness.adapter.mcp_url);
  assert.doesNotMatch(joined, /bash|sh -c|whoami/);
  const principal = translateIngressPrincipal(harness.adapter);
  assert.equal(principal.id, 'ingress:chatgpt-secure-mcp');
  assert.equal(principal.kind, 'chatgpt');
  assert.equal(principal.id.includes('tunnel_'), false);
  assert.equal(computeBackoff(0, { initial_ms: 50, max_ms: 400, multiplier: 2 }), 50);
  assert.equal(computeBackoff(3, { initial_ms: 50, max_ms: 400, multiplier: 2 }), 400);
  await fs.promises.rm(harness.root, { recursive: true, force: true });
});

test('managed runtime plan passes the api key by file reference, never raw env', async () => {
  const harness = await makeAdapterHarness();
  const secrets = loadAdapterSecrets(harness.adapter.secrets);
  const plan = buildProcessPlan({
    adapter: harness.adapter,
    secrets,
    useManagedRuntime: true,
    binaryPath: FAKE_BIN,
  });
  assert.equal(plan.argv[1], 'runtimes');
  assert.equal(plan.env.CONTROL_PLANE_API_KEY, `file:${secrets.api_key_file}`);
  assert.equal(JSON.stringify(plan.env).includes(harness.apiKey), false);
  assert.equal(JSON.stringify(plan.argv).includes(harness.apiKey), false);
  await fs.promises.rm(harness.root, { recursive: true, force: true });
});
