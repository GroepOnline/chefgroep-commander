import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitForReady(child, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`gateway CLI did not become ready: ${output}`)), timeoutMs);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes('commander.gateway.ready')) {
        clearTimeout(timer);
        resolve(output);
      }
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      if (!output.includes('commander.gateway.ready')) {
        clearTimeout(timer);
        reject(new Error(`gateway CLI exited before ready (${code})`));
      }
    });
  });
}

test('gateway CLI runs as a fixed-port side-by-side service with health', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-service-'));
  const port = await reservePort();
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      COMMANDER_DEVICE_ID: 'dev-canary',
      COMMANDER_CWD: cwd,
      COMMANDER_ALLOWED_DIRS: cwd,
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForReady(child);
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, 'chefgroep-commander-gateway');
    assert.equal(health.device_id, 'dev-canary');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
