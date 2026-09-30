import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://identity.example';
const COMMON = {
  COMMANDER_OAUTH_RESOURCE: RESOURCE,
  COMMANDER_OAUTH_AUTHORIZATION_SERVER: ISSUER,
  COMMANDER_OAUTH_PLANE: 'internal',
};

async function fixture(t, overrides) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-oauth-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !key.startsWith('COMMANDER_') && !key.startsWith('CHEFGROEP_')));
  return {
    port,
    env: {
      ...env,
      HOME: root,
      XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_STATE_HOME: path.join(root, 'state'),
      COMMANDER_DEVICE_ID: 'oauth-cli-test',
      COMMANDER_CWD: root,
      COMMANDER_ALLOWED_DIRS: root,
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: String(port),
      ...overrides,
    },
  };
}

test('CLI starts with explicit JWKS and shared OAuth settings without introspection', async (t) => {
  const { env, port } = await fixture(t, {
    ...COMMON,
    COMMANDER_OAUTH_JWKS_URL: `${ISSUER}/keys`,
  });
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  });
  await new Promise((resolve, reject) => {
    let output = '';
    let errors = '';
    const timer = setTimeout(() => reject(new Error('OAuth CLI readiness timed out')), 8000);
    child.stderr.on('data', (chunk) => { errors += chunk; });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('commander.gateway.ready')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`OAuth CLI exited before ready (${code}): ${errors}`));
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  const health = await fetch(`${origin}/healthz`);
  assert.equal((await health.json()).auth_required, true);
  const response = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });
  assert.equal(response.status, 401);
  const metadata = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
  assert.deepEqual((await metadata.json()).authorization_servers, [ISSUER]);
});

test('CLI rejects mixed, empty and incomplete OAuth validation configuration', async (t) => {
  for (const overrides of [
    { ...COMMON },
    { ...COMMON, COMMANDER_OAUTH_JWKS_URL: '' },
    { ...COMMON, COMMANDER_OAUTH_JWKS_URL: `${ISSUER}/keys`, COMMANDER_OAUTH_PLANE: '' },
    { ...COMMON, COMMANDER_OAUTH_JWKS_URL: `${ISSUER}/keys`, COMMANDER_OAUTH_INTROSPECTION_URL: `${ISSUER}/introspect` },
    { ...COMMON, COMMANDER_OAUTH_JWKS_URL: `${ISSUER}/keys`, COMMANDER_OAUTH_SERVICE_TOKEN_FILE: '/nonexistent-credential' },
    { ...COMMON, COMMANDER_OAUTH_JWKS_URL: `${ISSUER}/keys`, COMMANDER_OAUTH_INTROSPECTION_URL: '' },
  ]) {
    const { env } = await fixture(t, overrides);
    const result = spawnSync(process.execPath, ['packages/gateway/src/cli.mjs'], {
      env,
      encoding: 'utf8',
      timeout: 8000,
    });
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /commander.gateway.ready/);
    assert.match(result.stderr, /OAuth (?:requires|JWKS requires|cannot combine)/);
    assert.doesNotMatch(result.stderr, /ENOENT|EADDRINUSE/);
  }
});
