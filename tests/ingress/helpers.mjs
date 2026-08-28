import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAKE_BIN = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures/fake-tunnel-client.mjs',
);

try {
  fs.chmodSync(FAKE_BIN, 0o755);
} catch {
  /* best-effort for parallel tests */
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function tunnelId() {
  return `tunnel_${'ab'.repeat(16)}`;
}

export function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export async function makeAdapterHarness(overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-ingress-'));
  fs.chmodSync(FAKE_BIN, 0o755);
  const secretsDir = path.join(root, 'secrets');
  fs.mkdirSync(secretsDir, { mode: 0o700 });
  const tunnelFile = path.join(secretsDir, 'tunnel-id');
  const keyFile = path.join(secretsDir, 'api-key');
  const apiKey = overrides.apiKey || 'sk-test-restricted-tunnels-read-use-0001';
  fs.writeFileSync(tunnelFile, `${overrides.tunnelId || tunnelId()}\n`, { mode: 0o600 });
  fs.writeFileSync(keyFile, `${apiKey}\n`, { mode: 0o600 });
  const statusFile = path.join(root, 'status.json');
  const stateDir = path.join(root, 'fake-state');
  fs.mkdirSync(stateDir);
  const healthPort = overrides.healthPort || (await reservePort());
  const adapter = {
    id: 'chatgpt-secure-mcp',
    type: 'openai-secure-mcp-tunnel',
    enabled: true,
    mcp_url: overrides.mcp_url || 'http://127.0.0.1:18791/mcp',
    binary_path: overrides.binary_path || FAKE_BIN,
    binary_sha256: overrides.binary_sha256 || sha256File(FAKE_BIN),
    health_listen_addr: overrides.health_listen_addr || `127.0.0.1:${healthPort}`,
    supervision: overrides.supervision || 'foreground',
    flavor: overrides.flavor || 'tunnel-client-runtime',
    backoff: { initial_ms: 50, max_ms: 200, multiplier: 2 },
    status_file: statusFile,
    secrets: {
      tunnel_id_file: tunnelFile,
      api_key_file: keyFile,
    },
  };
  if (overrides.adapter) Object.assign(adapter, overrides.adapter);
  if (overrides.omitStatusFile) delete adapter.status_file;
  const config = { adapters: [adapter] };
  const configPath = path.join(root, 'ingress.json');
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return {
    root,
    config,
    configPath,
    adapter,
    apiKey,
    statusFile,
    stateDir,
    healthPort,
    fakeBin: FAKE_BIN,
  };
}
