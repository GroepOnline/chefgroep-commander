import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { bearerFromTokenFile } from '../../packages/gateway/src/auth.mjs';
import { anonymousMcpAllowed, createGateway } from '../../packages/gateway/src/server.mjs';

const TOKEN = 'commander-fleet-auth-token-0123456789';
const ISSUER = 'https://auth.example.test';
const TAILNET = '100.64.1.5';

function gatewayOptions(extra = {}) {
  return {
    deviceId: 'dev-fleet-auth',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    port: 0,
    ...extra,
  };
}

test('HTTP loopback issuer metadata does not enable insecure operator token exchange', async (t) => {
  const issuer = 'http://127.0.0.1:9000';
  const gateway = createGateway(gatewayOptions({
    oauthAuthorizationServer: issuer,
    treatBindAsRemote: true,
  }));
  t.after(() => gateway.close());
  const address = await gateway.listen();
  const metadata = await fetch(`http://127.0.0.1:${address.port}/.well-known/oauth-protected-resource`);
  assert.deepEqual((await metadata.json()).authorization_servers, [issuer]);
  const denied = await mcp(address.url, { body: initBody });
  assert.equal(denied.status, 401);
  const app = await fetch(`http://127.0.0.1:${address.port}/app`, { redirect: 'manual' });
  assert.equal(app.status, 503);
});

test('dual bind reuses the reported ephemeral port for the fleet listener', async (t) => {
  const listen = http.Server.prototype.listen;
  const bound = [];
  t.mock.method(http.Server.prototype, 'listen', function (port, host, ...args) {
    bound.push({ port, host });
    return listen.call(this, port, host === TAILNET ? '127.0.0.2' : host, ...args);
  });
  const gateway = createGateway(gatewayOptions({ fleetHost: TAILNET, bearerToken: TOKEN }));
  t.after(() => gateway.close());
  const address = await gateway.listen();
  assert.ok(address.port > 0);
  assert.deepEqual(bound, [
    { port: 0, host: '127.0.0.1' },
    { port: address.port, host: TAILNET },
  ]);
});

async function mcp(url, { method = 'POST', token, sessionId, body } = {}) {
  const headers = { Accept: 'application/json, text/event-stream' };
  if (method === 'POST') headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const response = await fetch(url, method === 'POST' ? {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  } : { method, headers });
  return response;
}

const initBody = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'fleet-auth', version: '0' },
  },
};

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

function portClosed(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port }, () => {
      socket.end();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });
}

function childEnv(overrides) {
  const env = { ...process.env };
  for (const key of [
    'COMMANDER_BEARER_TOKEN_FILE',
    'COMMANDER_MCP_TOKEN',
    'COMMANDER_OAUTH_AUTHORIZATION_SERVER',
    'COMMANDER_OAUTH_RESOURCE',
    'COMMANDER_OAUTH_INTROSPECTION_URL',
    'COMMANDER_OAUTH_SERVICE_TOKEN_FILE',
    'COMMANDER_OAUTH_PLANE',
    'COMMANDER_OAUTH_JWKS_URL',
    'COMMANDER_OAUTH_TOKEN_URL',
    'COMMANDER_CONNECT_UI',
    'COMMANDER_FLEET_HOST',
    'COMMANDER_HOST',
    'COMMANDER_PORT',
    'CHEFGROEP_AUTH_ISSUER',
  ]) delete env[key];
  return { ...env, ...overrides };
}

function runCli(env) {
  const child = spawn(process.execPath, ['packages/gateway/src/cli.mjs'], {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('gateway CLI did not exit'));
    }, 8000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return { child, exited, stderr: () => stderr };
}

test('non-loopback bind without authentication refuses to start', () => {
  assert.throws(
    () => createGateway(gatewayOptions({ host: TAILNET, fleetHost: TAILNET })),
    (error) => error.code === 'REMOTE_BIND_AUTH_REQUIRED' && /requires authentication/.test(error.message) && /not an identity/.test(error.message),
  );
  assert.throws(
    () => createGateway(gatewayOptions({ fleetHost: TAILNET })),
    (error) => error.code === 'REMOTE_BIND_AUTH_REQUIRED',
  );
  assert.throws(
    () => createGateway(gatewayOptions({ treatBindAsRemote: true })),
    (error) => error.code === 'REMOTE_BIND_AUTH_REQUIRED',
  );
  assert.throws(
    () => createGateway(gatewayOptions({
      host: '0.0.0.0',
      bearerToken: TOKEN,
    })),
    /not loopback/,
  );
  assert.throws(
    () => createGateway(gatewayOptions({
      host: TAILNET,
      fleetHost: TAILNET,
      oauthAuthorizationServer: '   ',
    })),
    (error) => error.code === 'REMOTE_BIND_AUTH_REQUIRED',
  );
});

test('empty or whitespace token file is not authentication for a non-loopback bind', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-fleet-token-'));
  try {
    for (const contents of ['', ' \n\t']) {
      const file = path.join(dir, 'token');
      await fs.writeFile(file, contents);
      const token = bearerFromTokenFile(await fs.readFile(file, 'utf8'));
      assert.equal(token, null);
      assert.throws(
        () => createGateway(gatewayOptions({ host: TAILNET, fleetHost: TAILNET, bearerToken: token })),
        (error) => error.code === 'REMOTE_BIND_AUTH_REQUIRED',
      );
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('gateway CLI exits non-zero and binds nothing when the fleet host has no authentication', async () => {
  const port = await reservePort();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-fleet-cli-'));
  const tokenFile = path.join(dir, 'blank-token');
  await fs.writeFile(tokenFile, '  \n');
  const { child, exited, stderr } = runCli(childEnv({
    COMMANDER_DEVICE_ID: 'dev-fleet-cli',
    COMMANDER_CWD: dir,
    COMMANDER_ALLOWED_DIRS: dir,
    COMMANDER_HOST: '127.0.0.1',
    COMMANDER_PORT: String(port),
    COMMANDER_FLEET_HOST: TAILNET,
    COMMANDER_BEARER_TOKEN_FILE: tokenFile,
  }));
  try {
    const code = await exited;
    assert.notEqual(code, 0);
    assert.match(stderr(), /requires authentication/);
    assert.doesNotMatch(stderr(), /EADDRNOTAVAIL|EADDRINUSE/);
    assert.equal(await portClosed(port), true);
  } finally {
    if (child.exitCode == null) child.kill('SIGTERM');
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('fleet bind failure closes the already-open loopback listener', async () => {
  const port = await reservePort();
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(port, '127.0.0.2', resolve);
  });
  const gw = createGateway(gatewayOptions({
    port, fleetHost: '127.0.0.2', bearerToken: TOKEN, treatBindAsRemote: true,
  }));
  try {
    await assert.rejects(gw.listen(), (error) => error.code === 'EADDRINUSE');
    assert.equal(await portClosed(port), true);
  } finally {
    await gw.close().catch(() => {});
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test('unauthenticated POST GET and DELETE on a non-loopback bind are 401 with no session', async () => {
  const gw = createGateway(gatewayOptions({
    treatBindAsRemote: true,
    bearerToken: TOKEN,
  }));
  const listening = await gw.listen();
  try {
    assert.equal(listening.host, '127.0.0.1');
    for (const method of ['POST', 'GET', 'DELETE']) {
      const response = await mcp(listening.url, {
        method,
        body: method === 'POST' ? initBody : undefined,
      });
      assert.equal(response.status, 401, method);
      assert.equal(response.headers.get('www-authenticate'), 'Bearer', method);
      assert.equal(response.headers.get('mcp-session-id'), null, method);
    }
    assert.equal(gw.sessionCount(), 0);
    const health = await fetch(listening.healthUrl);
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.auth_required, true);
    assert.ok(!JSON.stringify(body).includes(TOKEN), 'healthz leaked the configured bearer');
  } finally {
    await gw.close();
  }
});

test('valid bearer succeeds and the wrong bearer is 401 on a non-loopback bind', async () => {
  const gw = createGateway(gatewayOptions({
    treatBindAsRemote: true,
    bearerToken: TOKEN,
  }));
  const listening = await gw.listen();
  try {
    const wrong = await mcp(listening.url, { token: `${TOKEN}x`, body: initBody });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('mcp-session-id'), null);
    assert.equal(gw.sessionCount(), 0);

    const allowed = await mcp(listening.url, { token: TOKEN, body: initBody });
    assert.equal(allowed.status, 200);
    const sessionId = allowed.headers.get('mcp-session-id');
    assert.ok(sessionId);
    assert.equal(gw.sessionCount(), 1);
    const opened = await allowed.json();
    assert.equal(opened.result.serverInfo.name, 'chefgroep-commander-gateway');

    const stream = await mcp(listening.url, { method: 'GET', token: TOKEN, sessionId });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type'), /text\/event-stream/);

    const removed = await mcp(listening.url, { method: 'DELETE', token: TOKEN, sessionId });
    assert.equal(removed.status, 204);
    assert.equal(gw.sessionCount(), 0);
  } finally {
    await gw.close();
  }
});

test('loopback without a token still accepts initialize', async () => {
  const gw = createGateway(gatewayOptions());
  const listening = await gw.listen();
  try {
    assert.equal(listening.host, '127.0.0.1');
    const response = await mcp(listening.url, { body: initBody });
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('mcp-session-id'));
    assert.equal(gw.sessionCount(), 1);
    const health = await fetch(listening.healthUrl);
    const body = await health.json();
    assert.equal(body.auth_required, false);
  } finally {
    await gw.close();
  }
});

test('configured Auth issuer lets a remote bind construct and still rejects unauthenticated MCP', async () => {
  assert.equal(
    anonymousMcpAllowed('127.0.0.1', '127.0.0.1', { oauthConfigured: true }),
    false,
  );
  const classified = createGateway(gatewayOptions({
    host: TAILNET,
    fleetHost: TAILNET,
    oauthAuthorizationServer: ISSUER,
  }));
  assert.equal(classified.host, TAILNET);
  await classified.close();

  const gw = createGateway(gatewayOptions({
    treatBindAsRemote: true,
    oauthAuthorizationServer: ISSUER,
  }));
  const listening = await gw.listen();
  try {
    assert.equal(listening.host, '127.0.0.1');
    const denied = await mcp(listening.url, { body: initBody });
    assert.equal(denied.status, 401);
    assert.match(
      denied.headers.get('www-authenticate'),
      /Bearer resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp", error="invalid_token"/,
    );
    assert.equal(gw.sessionCount(), 0);
    const health = await fetch(listening.healthUrl);
    const body = await health.json();
    assert.equal(body.auth_required, true);
    const issuerHost = new URL(ISSUER).hostname;
    assert.equal(
      JSON.stringify(body).indexOf(issuerHost),
      -1,
      'healthz leaked the authorization server'
    );
    assert.equal(Object.hasOwn(body, 'authorization_server'), false);
    assert.equal(Object.hasOwn(body, 'oauth'), false);
    const originMeta = await fetch(`http://127.0.0.1:${listening.port}/.well-known/oauth-protected-resource`);
    const mcpMeta = await fetch(`http://127.0.0.1:${listening.port}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(originMeta.status, 200);
    assert.equal(mcpMeta.status, 200);
    assert.deepEqual((await originMeta.json()).authorization_servers, [ISSUER]);
    assert.deepEqual((await mcpMeta.json()).authorization_servers, [ISSUER]);
  } finally {
    await gw.close();
  }
});
