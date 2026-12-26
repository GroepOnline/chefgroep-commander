import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import test from 'node:test';
import { anonymousMcpAllowed, createGateway, isTailnetAddress, mcpBrowserOriginAllowed, resolveAuthorizationServer, resolveGatewayBind } from '../../packages/gateway/src/server.mjs';
import { requireDeviceAddress } from '../../packages/gateway/src/address.mjs';
import { Policy } from '../../packages/policy/src/index.js';

async function fakeNativeSupervisor(cwd, stdoutText = 'native-gateway') {
  const binary = path.join(cwd, 'fake-commanderd.cjs');
  await fs.writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const args = process.argv.slice(2);
if (args.length === 0) {
  process.stderr.write('usage: commanderd <command>' + String.fromCharCode(10));
  process.exit(2);
}
const statePath = args[args.indexOf('--state') + 1];
const deviceId = args[args.indexOf('--device') + 1];
let runtime = { schema_version: 1, device_id: deviceId, sessions: [], jobs: [], tasks: [] };
try { runtime = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}
const snapshots = new Map();
function persist() {
  fs.mkdirSync(require('node:path').dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(runtime));
}
function reply(value) { process.stdout.write(JSON.stringify(value) + '\\n'); }
reply({ event: 'ready', device_id: deviceId, reconcile: { jobs_checked: 0, process_groups_killed: 0, jobs_lost: 0, tasks_lost: 0 } });
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.action === 'spawn') {
    const snapshot = {
      device_id: deviceId, session_id: req.session_id, job_id: req.job_id,
      pid: process.pid, pgid: process.pid, state: 'exited', exit_code: 0, signal: null,
      stdout: ${JSON.stringify(stdoutText)}, stderr: '', stdout_cursor: ${stdoutText.length}, stderr_cursor: 0
    };
    snapshots.set(req.job_id, snapshot);
    runtime.jobs = runtime.jobs || [];
    runtime.jobs.push({
      job_id: req.job_id, session_id: req.session_id, pid: process.pid, pgid: process.pid,
      state: 'exited', exit_code: 0, signal: null, runtime_owner: 'commanderd',
      reason: 'fake-native-supervisor', updated_at_ms: Date.now()
    });
    persist();
    reply({ id: req.id, ok: true, snapshot });
    return;
  }
  if (req.action === 'snapshot') {
    reply({ id: req.id, ok: true, snapshot: snapshots.get(req.job_id) });
    return;
  }
  if (req.action === 'stdin_close') {
    const snapshot = snapshots.get(req.job_id);
    reply({ id: req.id, ok: true, snapshot });
    return;
  }
  if (req.action === 'cancel') {
    const snapshot = snapshots.get(req.job_id);
    if (snapshot) snapshot.state = 'cancelled';
    reply({ id: req.id, ok: true, snapshot });
    return;
  }
  if (req.action === 'runtime') {
    reply({ id: req.id, ok: true, runtime });
    return;
  }
  if (req.action === 'shutdown') {
    reply({ id: req.id, ok: true, cancelled_jobs: 0 });
    setImmediate(() => process.exit(0));
    return;
  }
  reply({ id: req.id, ok: false, error: 'unsupported action ' + req.action });
});
`, { mode: 0o700 });
  return binary;
}

async function mcp(url, { method, body, sessionId, origin, protocolVersion } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion;
  if (origin) headers.Origin = origin;
  const res = await fetch(url, {
    method: method || 'POST',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { res, text, json, sessionId: res.headers.get('mcp-session-id') };
}

test('PID-only addressing is rejected before HTTP', () => {
  assert.throws(
    () => requireDeviceAddress({ pid: 1234 }),
    /PID_ONLY_ROUTING_FORBIDDEN/,
  );
  const addr = requireDeviceAddress({ device_id: 'dev-a', session_id: 's1', job_id: 'j1' });
  assert.equal(addr.address, 'dev-a/s1/j1');
  assert.equal(addr.job_id, 'j1');
});

function dispatch(gateway, { method = 'GET', path: urlPath = '/mcp', remoteAddress = '127.0.0.1', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
    const req = new http.IncomingMessage(socket);
    req.method = method;
    req.url = urlPath;
    req.headers = {
      host: '127.0.0.1',
      accept: 'application/json',
      'content-type': 'application/json',
      ...headers,
    };
    const res = new http.ServerResponse(req);
    const chunks = [];
    res.write = (chunk) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      resolve({
        status: res.statusCode,
        headers: res.getHeaders(),
        body: Buffer.concat(chunks).toString('utf8'),
      });
    };
    try {
      gateway.server.emit('request', req, res);
      if (body) req.push(body);
      req.push(null);
    } catch (error) {
      reject(error);
    }
  });
}

test('anonymous MCP refuses browser CSRF and DNS-rebinding Host before allocating sessions', async () => {
  assert.equal(mcpBrowserOriginAllowed(undefined, '127.0.0.1:18791', { anonymousLoopback: true }), true);
  assert.equal(mcpBrowserOriginAllowed('https://chatgpt.com', '127.0.0.1:18791', { anonymousLoopback: true }), true);
  assert.equal(mcpBrowserOriginAllowed('http://localhost:18791', 'localhost:18791', { anonymousLoopback: true }), true);
  assert.equal(mcpBrowserOriginAllowed('http://[::1]:18791', '[::1]:18791', { anonymousLoopback: true }), true);
  assert.equal(mcpBrowserOriginAllowed('https://commander.chefgroep.online', 'commander.chefgroep.online', { anonymousLoopback: false }), true);
  assert.equal(mcpBrowserOriginAllowed('http://commander.chefgroep.online', 'commander.chefgroep.online', { anonymousLoopback: false }), false);
  assert.equal(mcpBrowserOriginAllowed(undefined, 'attacker.example', { anonymousLoopback: true }), false);
  assert.equal(mcpBrowserOriginAllowed('null', '127.0.0.1', { anonymousLoopback: true }), false);
  assert.equal(mcpBrowserOriginAllowed('https://chatgpt.com.evil.example', '127.0.0.1', { anonymousLoopback: true }), false);

  const gw = createGateway({ deviceId: 'dev-origin-guard', cwd: os.tmpdir(), host: '127.0.0.1' });
  try {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    for (const headers of [
      { host: '127.0.0.1', origin: 'https://evil.example' },
      { host: '127.0.0.1', origin: 'null' },
      { host: 'evil.example', origin: 'http://evil.example' },
      { host: 'evil.example' },
      { host: '127.0.0.1', origin: 'http://127.0.0.1.evil.example' },
    ]) {
      const rejected = await dispatch(gw, { method: 'POST', headers, body });
      assert.equal(rejected.status, 403, JSON.stringify(headers));
      assert.equal(JSON.parse(rejected.body).error, 'forbidden MCP origin or host');
      assert.equal(gw.sessionCount(), 0);
      const preflight = await dispatch(gw, { method: 'OPTIONS', headers });
      assert.equal(preflight.status, 403, JSON.stringify(headers));
      assert.equal(gw.sessionCount(), 0);
    }
    const { url } = await gw.listen();
    const realDenied = await fetch(url, { method: 'POST', headers: {
      origin: 'https://evil.example', 'content-type': 'text/plain',
    }, body });
    assert.equal(realDenied.status, 403);
    assert.equal(realDenied.headers.get('cache-control'), 'no-store');
    assert.equal(gw.sessionCount(), 0);
  } finally {
    await gw.close();
  }
});

test('fleet bind classification accepts only CGNAT and Tailscale IPv6', () => {
  assert.equal(isTailnetAddress('100.64.0.0'), true);
  assert.equal(isTailnetAddress('100.127.255.255'), true);
  assert.equal(isTailnetAddress('fd7a:115c:a1e0::1'), true);
  assert.equal(isTailnetAddress('fd7a:115c:a1e0:abcd::1'), true);
  for (const rejected of [
    '0.0.0.0',
    '::',
    '*',
    '8.8.8.8',
    '100.63.255.255',
    '100.128.0.0',
    '100.064.0.1',
    '::ffff:100.64.0.1',
    'fd7a:115c:a1e1::1',
    'fd7a:115c:a1e0::1%tailscale0',
    'fd7a:115c:a1e0:not-an-ip',
    'example.com',
    '100.64.1.5.example.com',
  ]) {
    assert.equal(isTailnetAddress(rejected), false, rejected);
    assert.throws(() => resolveGatewayBind({}, { COMMANDER_FLEET_HOST: rejected }), /not loopback/);
  }
});

test('anonymous MCP is loopback-only and a tailnet address is not an identity', () => {
  assert.equal(anonymousMcpAllowed('127.0.0.1', '127.0.0.1'), true);
  assert.equal(anonymousMcpAllowed('127.0.0.1', '127.0.0.1', { bearerConfigured: true }), false);
  assert.equal(anonymousMcpAllowed('127.0.0.1', '127.0.0.1', { remoteBound: true }), false);
  assert.equal(anonymousMcpAllowed('127.0.0.1', '127.0.0.1', { oauthConfigured: true }), false);
  assert.equal(anonymousMcpAllowed('100.64.1.5', '100.65.83.86'), false);
  assert.equal(anonymousMcpAllowed('100.64.1.5', '100.65.83.86', { bearerConfigured: true }), false);
  assert.equal(anonymousMcpAllowed('100.64.1.5', '203.0.113.10'), false);
});

test('createGateway rejects public binds and a tailnet fleet host without authentication', () => {
  assert.throws(
    () => createGateway({ deviceId: 'dev-a', cwd: os.tmpdir(), host: '0.0.0.0' }),
    /not loopback/,
  );
  assert.throws(
    () => resolveGatewayBind({}, { COMMANDER_FLEET_HOST: '0.0.0.0' }),
    /0\.0\.0\.0 is not loopback/,
  );
  assert.throws(
    () => createGateway({
      deviceId: 'dev-a',
      cwd: os.tmpdir(),
      host: '203.0.113.10',
      fleetHost: '203.0.113.10',
      bearerToken: 't'.repeat(32),
    }),
    /not loopback/,
  );
  assert.equal(resolveGatewayBind({}).host, '127.0.0.1');
  const tailnet = '100.64.1.5';
  assert.deepEqual(resolveGatewayBind({}, { COMMANDER_FLEET_HOST: tailnet }), {
    host: tailnet,
    fleetHost: tailnet,
  });
  assert.throws(
    () => createGateway({
      deviceId: 'dev-a',
      cwd: os.tmpdir(),
      env: { COMMANDER_FLEET_HOST: tailnet },
    }),
    /requires authentication/,
  );
  const gw = createGateway({
    deviceId: 'dev-a',
    cwd: os.tmpdir(),
    env: { COMMANDER_FLEET_HOST: tailnet },
    bearerToken: 't'.repeat(32),
  });
  assert.equal(gw.host, tailnet);
  return gw.close();
});

test('protected-resource metadata echoes the issuer and the request host', async () => {
  const issuer = 'https://issuer.example.test';
  assert.equal(
    resolveAuthorizationServer({}, { COMMANDER_OAUTH_AUTHORIZATION_SERVER: issuer }),
    issuer,
  );
  assert.equal(resolveAuthorizationServer({}, {}), null);

  const unconfigured = createGateway({
    deviceId: 'dev-meta-off',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
  });
  const open = await unconfigured.listen();
  try {
    const missing = await fetch(`http://${open.host}:${open.port}/.well-known/oauth-protected-resource`);
    assert.equal(missing.status, 404);
    assert.equal(JSON.stringify(await missing.json()).includes('authorization_servers'), false);
  } finally {
    await unconfigured.close();
  }

  const gw = createGateway({
    deviceId: 'dev-meta',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    env: { COMMANDER_OAUTH_AUTHORIZATION_SERVER: issuer },
  });
  const listening = await gw.listen();
  try {
    const originMeta = await fetch(`http://${listening.host}:${listening.port}/.well-known/oauth-protected-resource`);
    const mcpMeta = await fetch(`http://${listening.host}:${listening.port}/.well-known/oauth-protected-resource/mcp`);
    assert.equal(originMeta.status, 200);
    assert.equal(mcpMeta.status, 200);
    const body = await originMeta.json();
    assert.deepEqual(body.authorization_servers, [issuer]);
    assert.equal(body.resource, `http://${listening.host}:${listening.port}/mcp`);
    assert.deepEqual(await mcpMeta.json(), body);
    assert.equal(JSON.stringify(body).includes('chefgroep.online'), false);
  } finally {
    await gw.close();
  }
});

test('public POST /mcp without a token returns 401, including a non-tailnet peer on the fleet bind', async () => {
  const token = 't'.repeat(32);
  const authed = createGateway({
    deviceId: 'dev-public-auth',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    bearerToken: token,
  });
  const listening = await authed.listen();
  try {
    const denied = await fetch(`http://127.0.0.1:${listening.port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('www-authenticate')?.startsWith('Bearer'), true);
  } finally {
    await authed.close();
  }

  assert.throws(
    () => createGateway({
      deviceId: 'dev-fleet-public',
      cwd: os.tmpdir(),
      host: '100.64.1.5',
      fleetHost: '100.64.1.5',
    }),
    /requires authentication/,
  );
});

test('a tailnet peer cannot call the fleet bind without a credential', async () => {
  const token = 't'.repeat(32);
  const fleet = createGateway({
    deviceId: 'dev-fleet-peer',
    cwd: os.tmpdir(),
    host: '100.64.1.5',
    fleetHost: '100.64.1.5',
    bearerToken: token,
  });
  try {
    const response = await dispatch(fleet, {
      method: 'POST',
      remoteAddress: '100.64.8.8',
      headers: { host: '100.64.1.5' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(response.status, 401);
    assert.equal(response.body, JSON.stringify({ error: 'unauthorized' }));
    assert.equal(response.headers['mcp-session-id'], undefined);
    assert.equal(fleet.sessionCount(), 0);
  } finally {
    await fleet.close();
  }
});

test('protected-resource metadata does not let Host spoof the issuer', async () => {
  const issuer = 'https://issuer.example.test';
  assert.equal(resolveAuthorizationServer({}, { COMMANDER_OAUTH_AUTHORIZATION_SERVER: 'javascript:alert(1)' }), null);
  assert.equal(resolveAuthorizationServer({}, { COMMANDER_OAUTH_AUTHORIZATION_SERVER: 'https://user:pass@issuer.example.test' }), null);
  const gw = createGateway({
    deviceId: 'dev-host',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    env: { COMMANDER_OAUTH_AUTHORIZATION_SERVER: issuer },
  });
  const hostile = await dispatch(gw, {
    remoteAddress: '203.0.113.10',
    path: '/.well-known/oauth-protected-resource',
    headers: { host: 'evil.example', 'x-forwarded-proto': 'https' },
  });
  assert.equal(hostile.status, 200);
  const body = JSON.parse(hostile.body);
  assert.deepEqual(body.authorization_servers, [issuer]);
  assert.equal(body.resource, 'http://evil.example/mcp');
  assert.equal(hostile.headers.location, undefined);
  const broken = await dispatch(gw, {
    path: '/.well-known/oauth-protected-resource',
    headers: { host: '127.0.0.1:99999' },
  });
  assert.equal(broken.status, 400);
});

test('ChatGPT-shaped Streamable HTTP: initialize, list, run with device affinity', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-'));
  process.env.CHEF_FAKE_SERVICE_TOKEN = 'should-never-reach-child';
  const gw = createGateway({ deviceId: 'dev-loopback', cwd, host: '127.0.0.1', taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }) });
  const { url, host } = await gw.listen();
  try {
    assert.equal(host, '127.0.0.1');

    const init = await mcp(url, {
      origin: 'https://chatgpt.com',
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'chatgpt', version: '0' },
        },
      },
    });
    assert.equal(init.res.status, 200);
    assert.ok(init.sessionId);
    assert.equal(init.json.result.serverInfo.name, 'chefgroep-commander-gateway');
    assert.equal(init.json.result.protocolVersion, '2025-06-18');
    assert.match(init.json.result.instructions, /structuredContent.*protocol truth/i);
    assert.match(init.res.headers.get('access-control-allow-origin'), /^https:\/\/chatgpt\.com$/);

    const missingSid = await mcp(url, {
      body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    assert.equal(missingSid.res.status, 400);

    const listed = await mcp(url, {
      sessionId: init.sessionId,
      body: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
    });
    assert.equal(listed.res.status, 200);
    assert.deepEqual(
      listed.json.result.tools.map((t) => t.name),
      ['machine.devices', 'machine.run', 'machine.job', 'machine.lease', 'machine.workspace', 'machine.service', 'machine.screenshot', 'machine.task'],
    );

    const noDevice = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { command: 'true', pid: 9 } },
      },
    });
    assert.match(noDevice.json.error.message, /PID_ONLY_ROUTING_FORBIDDEN|device_id/);

    const wrongDevice = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'someone-else', command: 'true' },
        },
      },
    });
    assert.equal(wrongDevice.json.error.data.code, 'UNKNOWN_DEVICE');

    const disabledShot = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 55,
        method: 'tools/call',
        params: {
          name: 'machine.screenshot',
          arguments: { device_id: 'dev-loopback' },
        },
      },
    });
    assert.equal(disabledShot.json.error.data.code, 'SCREEN_CAPTURE_DISABLED');

    const run = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: 'dev-loopback',
            session_id: 'chat-1',
            command: 'printf %s "ok:$CHEF_FAKE_SERVICE_TOKEN"',
          },
        },
      },
    });
    assert.equal(run.res.status, 200);
    const env = run.json.result.structuredContent;
    assert.equal(env.status, 'exited');
    assert.equal(env.exit_code, 0);
    assert.equal(env.stdout, 'ok:');
    assert.equal(env.device_id, 'dev-loopback');
    assert.equal(env.session_id, 'chat-1');
    assert.equal(env.protocol, 'chefgroep.commander.protocol.v1');
    assert.match(env.job_id, /^job_[0-9a-f]{32}$/);
    assert.equal(typeof env.pid, 'number');
    assert.equal(env.address, undefined);
  } finally {
    delete process.env.CHEF_FAKE_SERVICE_TOKEN;
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('initialize negotiates the MCP protocol version instead of always answering the fixed constant', async () => {
  const gw = createGateway({ deviceId: 'dev-negotiation', cwd: os.tmpdir(), host: '127.0.0.1' });
  try {
    const initialize = async (protocolVersion, withParams = true) => {
      const response = await dispatch(gw, {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          ...(withParams
            ? {
                params: {
                  ...(protocolVersion === undefined ? {} : { protocolVersion }),
                  capabilities: {},
                  clientInfo: { name: 'test', version: '0' },
                },
              }
            : {}),
        }),
      });
      assert.equal(response.status, 200);
      return JSON.parse(response.body).result;
    };
    // The version observed on the real ChatGPT client is echoed back.
    assert.equal((await initialize('2025-11-25')).protocolVersion, '2025-11-25');
    // The previously hard-coded constant is still echoed when requested.
    assert.equal((await initialize('2025-06-18')).protocolVersion, '2025-06-18');
    // Missing or unknown versions keep the previous fixed fallback.
    assert.equal((await initialize(undefined)).protocolVersion, '2025-06-18');
    assert.equal((await initialize('2099-01-01')).protocolVersion, '2025-06-18');
    assert.equal((await initialize(undefined, false)).protocolVersion, '2025-06-18');
  } finally {
    await gw.close();
  }
});


test('ChatGPT and older MCP clients negotiate and retain independent session versions for initialize/list/run', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-mcp-versions-'));
  const gw = createGateway({ deviceId: 'dev-versioned', cwd, host: '127.0.0.1', taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }) });
  const { url } = await gw.listen();
  try {
    for (const protocolVersion of ['2025-11-25', '2025-06-18']) {
      const init = await mcp(url, {
        origin: 'https://chatgpt.com',
        body: {
          jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion, capabilities: {}, clientInfo: { name: 'chatgpt', version: '0' } },
        },
      });
      assert.equal(init.res.status, 200);
      assert.equal(init.json.result.protocolVersion, protocolVersion);
      assert.equal(init.res.headers.get('mcp-protocol-version'), protocolVersion);
      assert.ok(init.sessionId);

      const initialized = await mcp(url, {
        sessionId: init.sessionId, protocolVersion,
        body: { jsonrpc: '2.0', method: 'notifications/initialized' },
      });
      assert.equal(initialized.res.status, 202);
      assert.equal(initialized.res.headers.get('mcp-protocol-version'), protocolVersion);

      const listed = await mcp(url, {
        sessionId: init.sessionId, protocolVersion,
        body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      });
      assert.equal(listed.res.status, 200);
      assert.equal(listed.res.headers.get('mcp-protocol-version'), protocolVersion);
      assert.ok(listed.json.result.tools.some((tool) => tool.name === 'machine.run'));

      const run = await mcp(url, {
        sessionId: init.sessionId, protocolVersion,
        body: {
          jsonrpc: '2.0', id: 3, method: 'tools/call',
          params: { name: 'machine.run', arguments: {
            device_id: 'dev-versioned', session_id: 'versioned-chat', command: 'printf compatible',
          } },
        },
      });
      assert.equal(run.res.status, 200);
      assert.equal(run.res.headers.get('mcp-protocol-version'), protocolVersion);
      assert.equal(run.json.result.structuredContent.stdout, 'compatible');
      assert.equal(run.json.error, undefined);

      for (const mismatch of ['2099-01-01', protocolVersion === '2025-11-25' ? '2025-06-18' : '2025-11-25']) {
        const rejected = await mcp(url, {
          sessionId: init.sessionId, protocolVersion: mismatch,
          body: { jsonrpc: '2.0', id: 4, method: 'tools/list' },
        });
        assert.equal(rejected.res.status, 400);
        assert.match(rejected.json.error, /MCP-Protocol-Version/);
      }
      // Legacy clients that omitted the header can still use their session.
      const missingHeader = await mcp(url, {
        sessionId: init.sessionId,
        body: { jsonrpc: '2.0', id: 5, method: 'tools/list' },
      });
      assert.equal(missingHeader.res.status, 200);
      assert.equal(missingHeader.res.headers.get('mcp-protocol-version'), protocolVersion);
    }
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('machine.run can use the native commanderd seam without changing MCP shape', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-gw-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const binary = await fakeNativeSupervisor(cwd, 'native-gateway');
  const gw = createGateway({
    deviceId: 'dev-native-gw', cwd, persistDir, nativeCommanderdPath: binary,
    allowedDirectories: [cwd],
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }),
  });
  const { url } = await gw.listen();
  try {
    const init = await mcp(url, { body: {
      jsonrpc: '2.0', id: 20, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
      },
    } });
    const run = await mcp(url, { sessionId: init.sessionId, body: {
      jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'machine.run', arguments: {
        device_id: 'dev-native-gw', session_id: 'native-chat', command: 'printf ignored-by-fake',
      } },
    } });
    assert.equal(run.res.status, 200);
    const result = run.json.result.structuredContent;
    assert.equal(result.protocol, 'chefgroep.commander.protocol.v1');
    assert.equal(result.stdout, 'native-gateway');
    assert.equal(result.device_id, 'dev-native-gw');
    assert.equal(result.session_id, 'native-chat');
    assert.match(result.job_id, /^job_[0-9a-f]{32}$/);
    const healthResponse = await fetch(url.replace(/\/mcp$/, '/healthz'));
    const health = await healthResponse.json();
    assert.equal(health.status, 'healthy');
    assert.equal(health.runtime.execution_mode, 'native');
    assert.equal(health.runtime.native.configured, true);
    assert.equal(health.runtime.native.available, true);
    assert.equal(JSON.stringify(health).includes(binary), false);
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('concurrent native machine.run calls share one persistent ledger writer and do not mutate Node runtime.json', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-native-run-ledger-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const binary = await fakeNativeSupervisor(cwd, 'isolated');
  const gw = createGateway({
    deviceId: 'dev-run-ledger', cwd, persistDir, nativeCommanderdPath: binary,
    allowedDirectories: [cwd],
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }),
  });
  const { url } = await gw.listen();
  try {
    const init = await mcp(url, { body: {
      jsonrpc: '2.0', id: 30, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
      },
    } });
    const runs = await Promise.all([31, 32].map((id) => mcp(url, { sessionId: init.sessionId, body: {
      jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'machine.run', arguments: {
        device_id: 'dev-run-ledger', session_id: 'native-isolated', command: 'printf ignored-by-fake',
      } },
    } })));
    assert.ok(runs.every((run) => run.res.status === 200));
    const jobIds = runs.map((run) => run.json.result.structuredContent.job_id);
    const nodeLedgerPath = path.join(persistDir, 'runtime.json');
    const nativeLedgerPath = path.join(persistDir, 'native-run-runtime.json');
    const nativeLedger = JSON.parse(await fs.readFile(nativeLedgerPath, 'utf8'));
    assert.deepEqual(
      nativeLedger.jobs.map((job) => job.job_id).sort(),
      [...jobIds].sort(),
    );
    assert.ok(nativeLedger.jobs.every((job) => job.runtime_owner === 'commanderd'));
    let nodeJobs = [];
    try {
      const nodeLedger = JSON.parse(await fs.readFile(nodeLedgerPath, 'utf8'));
      nodeJobs = Array.isArray(nodeLedger.jobs) ? nodeLedger.jobs : [];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    assert.equal(nodeJobs.filter((job) => jobIds.includes(job.job_id)).length, 0);
    assert.equal(nodeJobs.filter((job) => job.runtime_owner === 'commanderd').length, 0);
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('corrupt startup persistence keeps health alive and local execution fail-closed', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-corrupt-startup-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const runtimePath = path.join(persistDir, 'runtime.json');
  await fs.writeFile(runtimePath, '{broken');
  const gw = createGateway({
    deviceId: 'dev-corrupt-startup', cwd, persistDir, allowedDirectories: [cwd],
  });
  const { url } = await gw.listen();
  try {
    const healthResponse = await fetch(url.replace(/\/mcp$/, '/healthz'));
    const health = await healthResponse.json();
    assert.equal(healthResponse.status, 503);
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.runtime.persistence.runtime_ledger, 'corrupt');
    assert.ok(health.runtime.degraded_reasons.includes('runtime_initialization_failed'));

    const init = await mcp(url, { body: {
      jsonrpc: '2.0', id: 80, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
      },
    } });
    assert.equal(init.res.status, 200);
    const run = await mcp(url, { sessionId: init.sessionId, body: {
      jsonrpc: '2.0', id: 81, method: 'tools/call', params: { name: 'machine.run', arguments: {
        device_id: 'dev-corrupt-startup', session_id: 'blocked', command: 'true',
      } },
    } });
    assert.equal(run.json.error.data.code, 'LOCAL_RUNTIME_UNHEALTHY');
    assert.equal(await fs.readFile(runtimePath, 'utf8'), '{broken');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('parseable-invalid startup persistence keeps health alive and local execution fail-closed', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-invalid-startup-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const runtimePath = path.join(persistDir, 'runtime.json');
  const invalid = JSON.stringify({
    schema_version: 1,
    sessions: [],
    jobs: [],
    tasks: [],
  });
  await fs.writeFile(runtimePath, invalid);
  const gw = createGateway({
    deviceId: 'dev-invalid-startup', cwd, persistDir, allowedDirectories: [cwd],
  });
  const { url } = await gw.listen();
  try {
    const healthResponse = await fetch(url.replace(/\/mcp$/, '/healthz'));
    const health = await healthResponse.json();
    assert.equal(healthResponse.status, 503);
    assert.equal(health.ok, false);
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.runtime.persistence.runtime_ledger, 'invalid');
    assert.equal(health.runtime.execution_mode, 'compatibility');
    assert.ok(health.runtime.degraded_reasons.includes('runtime_ledger_invalid'));
    assert.ok(health.runtime.degraded_reasons.includes('runtime_initialization_failed'));

    const init = await mcp(url, { body: {
      jsonrpc: '2.0', id: 90, method: 'initialize', params: {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
      },
    } });
    assert.equal(init.res.status, 200);
    const run = await mcp(url, { sessionId: init.sessionId, body: {
      jsonrpc: '2.0', id: 91, method: 'tools/call', params: { name: 'machine.run', arguments: {
        device_id: 'dev-invalid-startup', session_id: 'blocked', command: 'true',
      } },
    } });
    assert.equal(run.json.error.data.code, 'LOCAL_RUNTIME_UNHEALTHY');
    assert.equal(await fs.readFile(runtimePath, 'utf8'), invalid);
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('POST /mcp returns -32700 for empty body and enforces jsonrpc 2.0 and non-null request IDs', async () => {
  const gw = createGateway({ deviceId: 'dev-jsonrpc-strict', cwd: os.tmpdir(), host: '127.0.0.1' });
  const { url } = await gw.listen();
  try {
    const emptyPost = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: '',
    });
    assert.equal(emptyPost.status, 400);
    const emptyJson = await emptyPost.json();
    assert.equal(emptyJson.jsonrpc, '2.0');
    assert.equal(emptyJson.id, null);
    assert.equal(emptyJson.error.code, -32700);
    assert.equal(gw.sessionCount(), 0);

    // Invalid initialize requests (missing jsonrpc or null id) must not allocate a session.
    for (const invalidInit of [
      { id: 1, method: 'initialize', params: {} },
      { jsonrpc: '1.0', id: 1, method: 'initialize', params: {} },
      { jsonrpc: '2.0', id: null, method: 'initialize', params: {} },
    ]) {
      const res = await mcp(url, { body: invalidInit });
      assert.equal(res.res.status, 400, JSON.stringify(invalidInit));
      assert.equal(gw.sessionCount(), 0, JSON.stringify(invalidInit));
    }

    const init = await mcp(url, {
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} },
      },
    });
    assert.equal(init.res.status, 200);
    assert.ok(init.sessionId);

    for (const [payload, expectedId] of [
      [{ id: 2, method: 'tools/list' }, 2],
      [{ jsonrpc: '1.0', id: 3, method: 'tools/list' }, 3],
      [{ jsonrpc: '2.0', id: null, method: 'tools/list' }, null],
    ]) {
      const res = await mcp(url, { sessionId: init.sessionId, body: payload });
      assert.equal(res.res.status, 200, JSON.stringify(payload));
      assert.equal(res.json.error.code, -32600, JSON.stringify(payload));
      assert.equal(res.json.id, expectedId, JSON.stringify(payload));
    }
  } finally {
    await gw.close();
  }
});

test('GET /mcp keeps SSE stream open and closes cleanly on disconnect and gateway shutdown', async () => {
  const gw = createGateway({ deviceId: 'dev-sse-stream', cwd: os.tmpdir(), host: '127.0.0.1' });
  const { url } = await gw.listen();
  try {
    const controller = new AbortController();
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.equal(Buffer.from(first.value).toString('utf8'), ': connected\n\n');

    // Stream must remain open (second read does not resolve immediately).
    const stayedOpen = await Promise.race([
      reader.read().then((chunk) => (chunk.done ? 'closed' : 'data')),
      new Promise((resolve) => setTimeout(() => resolve('open'), 100)),
    ]);
    assert.equal(stayedOpen, 'open');

    controller.abort();
    await reader.cancel().catch(() => {});

    // Open a second SSE stream without aborting it and verify gw.close() terminates promptly.
    const second = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
    });
    assert.equal(second.status, 200);
    const secondReader = second.body.getReader();
    const secondFirst = await secondReader.read();
    assert.equal(Buffer.from(secondFirst.value).toString('utf8'), ': connected\n\n');
    await gw.close();
    const afterClose = await secondReader.read().catch(() => ({ done: true }));
    assert.equal(afterClose.done, true);
  } finally {
    await gw.close();
  }
});

test('loopback DELETE /mcp requires a valid Mcp-Session-Id', async () => {
  const gw = createGateway({ deviceId: 'dev-loopback-delete', cwd: os.tmpdir(), host: '127.0.0.1' });
  const { url } = await gw.listen();
  try {
    const missing = await mcp(url, { method: 'DELETE' });
    assert.equal(missing.res.status, 400);
    assert.match(missing.json.error, /missing Mcp-Session-Id/);

    const unknown = await mcp(url, { method: 'DELETE', sessionId: 'does-not-exist' });
    assert.equal(unknown.res.status, 404);
    assert.match(unknown.json.error, /unknown session/);

    const init = await mcp(url, {
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} },
      },
    });
    assert.equal(init.res.status, 200);
    assert.equal(gw.sessionCount(), 1);

    const deleted = await mcp(url, { method: 'DELETE', sessionId: init.sessionId });
    assert.equal(deleted.res.status, 204);
    assert.equal(gw.sessionCount(), 0);

    const afterDelete = await mcp(url, { method: 'DELETE', sessionId: init.sessionId });
    assert.equal(afterDelete.res.status, 404);
  } finally {
    await gw.close();
  }
});

test('GET /mcp SSE stream stays open when req emits close and closes on res close', async () => {
  const gw = createGateway({ deviceId: 'dev-sse-req-close', cwd: os.tmpdir(), host: '127.0.0.1' });
  try {
    const socket = new net.Socket();
    Object.defineProperty(socket, 'remoteAddress', { value: '127.0.0.1' });
    const req = new http.IncomingMessage(socket);
    req.method = 'GET';
    req.url = '/mcp';
    req.headers = {
      host: '127.0.0.1',
      accept: 'text/event-stream',
    };
    const res = new http.ServerResponse(req);
    const chunks = [];
    let ended = false;
    let resolveFirstWrite;
    const firstWrite = new Promise((resolve) => {
      resolveFirstWrite = resolve;
    });
    res.write = (chunk) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      resolveFirstWrite();
      return true;
    };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      ended = true;
      return res;
    };

    gw.server.emit('request', req, res);
    await firstWrite;
    assert.equal(res.statusCode, 200);
    assert.equal(Buffer.concat(chunks).toString('utf8'), ': connected\n\n');
    assert.equal(ended, false);

    // Completing the request stream (as Node 20+ does for bodyless GET) must not end the SSE response.
    req.push(null);
    req.emit('close');
    assert.equal(ended, false);

    // Closing the response stream cleans up and ends the stream.
    res.emit('close');
    assert.equal(ended, true);
  } finally {
    await gw.close();
  }
});

test('anonymous loopback GET /mcp validates Mcp-Session-Id when provided', async () => {
  const gw = createGateway({ deviceId: 'dev-loopback-get-sid', cwd: os.tmpdir(), host: '127.0.0.1' });
  const { url } = await gw.listen();
  try {
    // Unknown Mcp-Session-Id must be rejected with 404 before opening an SSE stream.
    const unknown = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        'Mcp-Session-Id': 'non-existent-session',
      },
    });
    assert.equal(unknown.status, 404);
    assert.match((await unknown.json()).error, /unknown session/);

    // Empty Mcp-Session-Id must be rejected with 400.
    const empty = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        'Mcp-Session-Id': '',
      },
    });
    assert.equal(empty.status, 400);
    assert.match((await empty.json()).error, /missing Mcp-Session-Id/);

    // Valid initialized session is accepted and closed when that session is deleted.
    const init = await mcp(url, {
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {} },
      },
    });
    assert.equal(init.res.status, 200);
    assert.ok(init.sessionId);

    const streamRes = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        'Mcp-Session-Id': init.sessionId,
      },
    });
    assert.equal(streamRes.status, 200);
    const reader = streamRes.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.equal(Buffer.from(first.value).toString('utf8'), ': connected\n\n');

    const deleted = await mcp(url, { method: 'DELETE', sessionId: init.sessionId });
    assert.equal(deleted.res.status, 204);

    const afterDelete = await reader.read().catch(() => ({ done: true }));
    assert.equal(afterDelete.done, true);
  } finally {
    await gw.close();
  }
});
