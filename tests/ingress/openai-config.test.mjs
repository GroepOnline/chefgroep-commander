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

test('lockfile pins exact v0.0.13 and never latest', () => {
  const lock = loadTunnelClientLock();
  assert.equal(lock.tag, 'v0.0.13');
  assert.equal(lock.version, '0.0.13');
  for (const artifact of Object.values(lock.artifacts)) {
    assert.match(artifact.sha256, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(artifact.url, /\/latest\//);
    assert.match(artifact.url, /\/v0\.0\.13\//);
  }
  const linuxAmd64 = selectArtifact(lock, { platform: 'linux', arch: 'x64', flavor: 'runtime' });
  assert.equal(linuxAmd64.sha256, '06886920f19537b77b8087bd4f534f0126e6c139f1ab452428ab8db2bf6a2769');
  assert.equal(hostPlatformArch('linux', 'arm64').id, 'linux-arm64');
  const plan = planPinnedInstall({ lock, platform: 'linux', arch: 'x64' });
  assert.equal(plan.artifact.url.includes('/latest/'), false);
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
  assert.equal(verified.version, '0.0.13');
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
