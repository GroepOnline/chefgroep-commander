import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { validateOpenAiTunnelAdapter } from '../../packages/ingress-openai-tunnel/src/config.mjs';
import { buildProcessPlan } from '../../packages/ingress-openai-tunnel/src/process-plan.mjs';
import { loadAdapterSecrets } from '../../packages/ingress-openai-tunnel/src/secrets.mjs';
import { FAKE_BIN, makeAdapterHarness, tunnelId } from './helpers.mjs';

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
