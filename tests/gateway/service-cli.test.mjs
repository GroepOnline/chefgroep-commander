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
    assert.equal(health.status, 'degraded');
    assert.equal(health.runtime.execution_mode, 'compatibility');
    assert.ok(health.runtime.degraded_reasons.includes('native_execution_not_configured'));
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('gateway CLI refuses enabled screen capture without bearer authentication', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-service-screen-auth-'));
  const port = await reservePort();
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      COMMANDER_DEVICE_ID: 'dev-screen-noauth-cli',
      COMMANDER_CWD: cwd,
      COMMANDER_ALLOWED_DIRS: cwd,
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: String(port),
      COMMANDER_SCREEN_CAPTURE: '1',
      COMMANDER_BEARER_TOKEN_FILE: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  try {
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('gateway CLI did not fail closed')), 4000);
      child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    assert.notEqual(code, 0);
    assert.match(stderr, /COMMANDER_SCREEN_CAPTURE requires COMMANDER_BEARER_TOKEN_FILE/);
  } finally {
    if (!child.killed) child.kill('SIGTERM');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});


test('gateway CLI rejects ambiguous inline and file device inventory sources', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-service-inventory-'));
  const inventory = path.join(cwd, 'devices.json');
  await fs.writeFile(inventory, '{"devices":[]}');
  const port = await reservePort();
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      COMMANDER_DEVICE_ID: 'dev-inventory-cli',
      COMMANDER_CWD: cwd,
      COMMANDER_ALLOWED_DIRS: cwd,
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: String(port),
      COMMANDER_DEVICE_INVENTORY: '{"devices":[]}',
      COMMANDER_DEVICE_INVENTORY_FILE: inventory,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  try {
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('gateway CLI did not reject ambiguous inventory')), 4000);
      child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    assert.notEqual(code, 0);
    assert.match(stderr, /set only one of COMMANDER_DEVICE_INVENTORY_FILE or COMMANDER_DEVICE_INVENTORY/);
  } finally {
    if (!child.killed) child.kill('SIGTERM');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('gateway CLI grant helper fails closed without an explicit repository owner policy', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-service-grant-policy-'));
  const port = await reservePort();
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      COMMANDER_DEVICE_ID: 'dev-grant-policy-cli',
      COMMANDER_CWD: cwd,
      COMMANDER_ALLOWED_DIRS: cwd,
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: String(port),
      COMMANDER_GITHUB_GRANT_HELPER: '/bin/true',
      COMMANDER_GITHUB_ALLOWED_OWNERS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  try {
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('gateway CLI did not fail closed')), 4000);
      child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    assert.notEqual(code, 0);
    assert.match(stderr, /repository materialization requires an explicit repository policy/);
  } finally {
    if (!child.killed) child.kill('SIGTERM');
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('gateway CLI accepts generic repository owner policy without ChefGroep grant env knowledge', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-service-generic-policy-'));
  const port = await reservePort();
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      COMMANDER_DEVICE_ID: 'dev-generic-policy-cli',
      COMMANDER_CWD: cwd,
      COMMANDER_ALLOWED_DIRS: cwd,
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: String(port),
      COMMANDER_GITHUB_ALLOWED_OWNERS: 'ExampleOrg',
      COMMANDER_GITHUB_ALLOWED_HOSTS: 'github.com',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForReady(child);
    const response = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(response.status, 200);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
