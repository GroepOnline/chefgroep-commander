import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import {
  bearerChallenge,
  classifyOAuthOperation,
  createOAuthAuthenticator,
  requiredOAuthScopes,
  sameGatewayIdentity,
} from '../../packages/gateway/src/oauth.mjs';
import { rsaJwkPair, signRs256 } from '../../packages/gateway/src/jwt.mjs';
import { Policy } from '../../packages/policy/src/index.js';
import { JobSupervisor } from '../../packages/jobs/src/index.js';
import { FileEngine } from '../../packages/files/src/engine.js';
import { SystemdServiceController } from '../../packages/gateway/src/service-control.mjs';

const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://identity.example';
const SERVICE_TOKEN = crypto.randomBytes(32).toString('base64url');
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };

test('malformed client JWTs are unauthorized rather than unavailable', async () => {
  const pair = rsaJwkPair();
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [pair.jwk] },
  });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  for (const token of [
    'only.two',
    'not-a-jwt',
    `${encode(null)}.${encode({})}.AA`,
    `${encode('header')}.${encode({})}.AA`,
    `${encode({ alg: 'RS256' })}.${encode(null)}.AA`,
  ]) {
    await assert.rejects(auth.authenticate(`Bearer ${token}`), { status: 401 });
  }
});

function oauthOptions(overrides = {}) {
  return {
    resource: RESOURCE,
    authorizationServer: ISSUER,
    introspectionUrl: `${ISSUER}/v1/introspect`,
    serviceToken: SERVICE_TOKEN,
    plane: 'internal',
    ...overrides,
  };
}

async function request(url, { token, session, body = initialize, method = 'POST' } = {}) {
  return fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(session ? { 'Mcp-Session-Id': session } : {}),
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
}

test('OAuth gateway requires authentication and advertises resource discovery', async () => {
  const gateway = createGateway({
    deviceId: 'oauth-device',
    cwd: os.tmpdir(),
    oauth: oauthOptions(),
  });
  const address = await gateway.listen();
  try {
    const response = await request(address.url);
    assert.equal(response.status, 401);
    assert.match(
      response.headers.get('www-authenticate'),
      /resource_metadata="https:\/\/commander.example\/\.well-known\/oauth-protected-resource\/mcp"/
    );
    const expectedMetadata = {
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ['commander:read', 'commander:execute'],
      bearer_methods_supported: ['header'],
      resource_name: 'ChefGroep Commander',
    };
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const metadata = await fetch(new URL(path, address.url));
      assert.equal(metadata.status, 200, path);
      assert.deepEqual(await metadata.json(), expectedMetadata);
    }
    assert.equal((await (await fetch(address.healthUrl)).json()).auth_required, true);
  } finally {
    await gateway.close();
  }
});

function active(sub = 'alice', scope = 'commander:read commander:execute', overrides = {}) {
  return {
    active: true,
    sub,
    plane: 'internal',
    scope,
    aud: RESOURCE,
    exp: Math.floor(Date.now() / 1000) + 300,
    ...overrides,
  };
}

async function fixture(t, { response = () => active(), ...options } = {}) {
  const calls = [];
  const oauth = oauthOptions({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      assert.equal(url, `${ISSUER}/v1/introspect`);
      assert.equal(init.headers.Authorization, `Bearer ${SERVICE_TOKEN}`);
      assert.equal(init.redirect, 'error');
      assert.equal(body.resource, RESOURCE);
      const result = await response(body.token);
      return result instanceof Response ? result : Response.json(result);
    },
  });
  const gateway = createGateway({ deviceId: 'oauth-device', cwd: os.tmpdir(), oauth, ...options });
  const address = await gateway.listen();
  t.after(() => gateway.close());
  async function start(token = 'alice') {
    const res = await request(address.url, { token });
    assert.equal(res.status, 200);
    return res.headers.get('mcp-session-id');
  }
  return { ...address, calls, start };
}

test('OAuth discovery advertises conservative tool scopes and the ChatGPT compatibility mirror', async (t) => {
  const f = await fixture(t, {
    appUi: true,
    bearerToken: 'static-commander-secret-0123456789',
    response: () => active('alice', 'commander:read'),
  });
  const session = await f.start();
  const res = await request(f.url, {
    token: 'alice',
    session,
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  });
  assert.equal(res.status, 200);
  const { result } = await res.json();
  assert.ok(result.tools.length > 1);
  for (const tool of result.tools) {
    const scopes = ['machine.workspace.inspect', 'machine.devices'].includes(tool.name)
      ? ['commander:read']
      : ['commander:read', 'commander:execute'];
    assert.deepEqual(tool.securitySchemes, [{ type: 'oauth2', scopes }], tool.name);
    assert.deepEqual(tool._meta.securitySchemes, tool.securitySchemes, tool.name);
    assert.ok(!JSON.stringify(tool).includes('static-commander-secret'));
  }
  const inspect = result.tools.find((tool) => tool.name === 'machine.workspace.inspect');
  assert.equal(inspect._meta.ui.resourceUri, 'ui://commander/workspace-v1.html');
  // Read-scoped discovery is allowed, but it never grants execution.
  const discovered = await request(f.url, {
    token: 'alice',
    session,
    body: {
      jsonrpc: '2.0',
      id: 22,
      method: 'tools/call',
      params: { name: 'machine.devices', arguments: {} },
    },
  });
  assert.equal(discovered.status, 200);
  assert.equal((await discovered.json()).result.structuredContent.selection, 'explicit_device_id');
  // Discovery hints do not grant execution to the read-only principal.
  const denied = await request(f.url, {
    token: 'alice',
    session,
    body: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { device_id: 'oauth-device' } },
    },
  });
  assert.equal(denied.status, 200);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.id, 3);
  assert.equal(deniedBody.result.isError, true);
  assert.match(deniedBody.result._meta['mcp/www_authenticate'][0], /insufficient_scope/);
  assert.match(deniedBody.result._meta['mcp/www_authenticate'][0], /resource_metadata=/);
});

test('static bearer discovery does not claim OAuth or unauthenticated access', async (t) => {
  const token = 'static-only-commander-secret';
  const gateway = createGateway({
    deviceId: 'static-device',
    cwd: os.tmpdir(),
    bearerToken: token,
  });
  const { url } = await gateway.listen();
  t.after(() => gateway.close());
  const init = await request(url, { token });
  assert.equal(init.status, 200);
  const res = await request(url, {
    token,
    session: init.headers.get('mcp-session-id'),
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  });
  assert.equal(res.status, 200);
  for (const tool of (await res.json()).result.tools) {
    assert.equal(tool.securitySchemes, undefined);
    assert.equal(tool._meta?.securitySchemes, undefined);
  }
});

test('every session request revalidates the token, including GET and DELETE after revocation', async (t) => {
  let revoked = false;
  const f = await fixture(t, { response: () => (revoked ? { active: false } : active()) });
  const session = await f.start();
  const body = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
  assert.equal((await request(f.url, { token: 'alice', session, body })).status, 200);
  revoked = true;
  for (const method of ['POST', 'GET', 'DELETE']) {
    assert.equal((await request(f.url, { token: 'alice', session, method, body })).status, 401);
  }
  assert.equal(f.calls.length, 5);
  revoked = false;
  // A rejected DELETE must not destroy the legitimate owner's session.
  assert.equal((await request(f.url, { token: 'alice', session, body })).status, 200);
});

test('OAuth MCP sessions fail closed during introspection outages and recover without stale grants', async (t) => {
  let state = 'read';
  const token = 'disposable-contract-token';
  const f = await fixture(t, {
    response: (presentedToken) => {
      if (presentedToken !== token || state === 'revoked') return { active: false };
      if (state === 'unavailable') throw new Error(SERVICE_TOKEN);
      if (state === 'malformed') return new Response('not-json');
      return active(
        'contract-agent',
        state === 'read' ? 'commander:read' : 'commander:read commander:execute'
      );
    },
  });
  const listTools = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  };
  const callTool = (name) => ({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name, arguments: {} },
  });

  assert.equal((await request(f.url, { body: initialize })).status, 401);
  assert.equal((await request(f.url, { token: 'invalid-token' })).status, 401);

  const session = await f.start(token);
  assert.equal((await request(f.url, { token, session, body: listTools })).status, 200);
  assert.equal(
    (await request(f.url, { token, session, body: callTool('machine.devices') })).status,
    200
  );
  const deniedRun = await request(f.url, { token, session, body: callTool('machine.run') });
  assert.equal(deniedRun.status, 200);
  const deniedRunBody = await deniedRun.json();
  assert.equal(deniedRunBody.result.isError, true);
  assert.match(deniedRunBody.result._meta['mcp/www_authenticate'][0], /insufficient_scope/);

  state = 'revoked';
  assert.equal((await request(f.url, { token, session, body: listTools })).status, 401);

  for (const failure of ['unavailable', 'malformed']) {
    state = failure;
    const denied = await request(f.url, { token, session, body: listTools });
    assert.equal(denied.status, 503, failure);
    assert.equal(denied.headers.get('cache-control'), 'no-store');
    assert.equal(denied.headers.get('www-authenticate'), null);
    assert.doesNotMatch(await denied.text(), new RegExp(SERVICE_TOKEN));
  }

  state = 'execute';
  assert.equal((await request(f.url, { token, session, body: listTools })).status, 200);
  assert.equal(
    (await request(f.url, { token, session, body: callTool('machine.run') })).status,
    200
  );
  const reconnected = await request(f.url, { token, body: initialize });
  assert.equal(reconnected.status, 200);
  const newSession = reconnected.headers.get('mcp-session-id');
  assert.ok(newSession);
  assert.notEqual(newSession, session);
  assert.equal((await request(f.url, { token, session: newSession, body: listTools })).status, 200);
  assert.equal(
    (await request(f.url, { token, session: newSession, body: callTool('machine.run') })).status,
    200
  );
});

test('session ownership is enforced for POST, GET, DELETE and static credentials', async (t) => {
  const staticToken = 'static-commander-secret-0123456789';
  const f = await fixture(t, { bearerToken: staticToken, response: (token) => active(token) });
  const session = await f.start();
  const body = { jsonrpc: '2.0', id: 2, method: 'ping' };
  for (const token of ['bob', staticToken]) {
    for (const method of ['POST', 'GET', 'DELETE']) {
      assert.equal((await request(f.url, { token, session, method, body })).status, 403);
    }
  }
  const staticSession = await f.start(staticToken);
  assert.equal(
    (await request(f.url, { token: staticToken, session: staticSession, body })).status,
    200
  );
  assert.equal(
    (await request(f.url, { token: 'alice', session: staticSession, body })).status,
    403
  );
  assert.equal((await request(f.url, { token: 'alice', session, body })).status, 200);
  assert.equal((await request(f.url, { token: 'alice', method: 'GET' })).status, 400);
});

test('protected session admission rejects missing, unknown and foreign IDs for every method', async (t) => {
  const staticToken = 'static-commander-secret-0123456789';
  const f = await fixture(t, { bearerToken: staticToken, response: (token) => active(token) });
  const body = { jsonrpc: '2.0', id: 2, method: 'ping' };
  for (const token of ['alice', staticToken]) {
    const foreignSession = await f.start('bob');
    for (const method of ['POST', 'GET', 'DELETE']) {
      for (const [session, status] of [
        [undefined, 400],
        ['unknown-session', 404],
        [foreignSession, 403],
      ]) {
        const res = await request(f.url, { token, session, method, body });
        assert.equal(res.status, status, `${token}/${method}/${session}`);
      }
      const ownedSession = await f.start(token);
      assert.equal(
        (await request(f.url, { token, session: ownedSession, method, body })).status,
        method === 'DELETE' ? 204 : 200
      );
    }
    assert.equal(
      (await request(f.url, { token: 'bob', session: foreignSession, body })).status,
      200
    );
    const ownedSession = await f.start(token);
    for (const session of [ownedSession, foreignSession, 'unknown-session']) {
      assert.equal((await request(f.url, { token, session })).status, 400);
    }
    assert.equal((await request(f.url, { token, session: ownedSession, body })).status, 200);
  }
});

test('static-only authentication requires owned GET and DELETE sessions', async (t) => {
  const token = 'static-commander-secret-0123456789';
  const gateway = createGateway({
    deviceId: 'static-device',
    cwd: os.tmpdir(),
    bearerToken: token,
  });
  const { url } = await gateway.listen();
  t.after(() => gateway.close());
  for (const method of ['GET', 'DELETE']) {
    assert.equal((await request(url, { token, method })).status, 400);
    assert.equal((await request(url, { token, method, session: 'unknown-session' })).status, 404);
    const res = await request(url, { token });
    assert.equal(res.status, 200);
    assert.equal(
      (await request(url, { token, method, session: res.headers.get('mcp-session-id') })).status,
      method === 'DELETE' ? 204 : 200
    );
  }
});

test('read scope admits explicit readonly actions and rejects mutation before routing', async (t) => {
  const forwarded = [];
  const f = await fixture(t, {
    response: () => active('reader', 'commander:read'),
    appUi: true,
    remoteRouter: {
      has: () => true,
      size: 1,
      async forward(_device, msg) {
        forwarded.push(msg);
        return { jsonrpc: '2.0', id: msg.id, result: {} };
      },
    },
  });
  const session = await f.start('reader');
  const readonly = [
    ['machine.job', 'get'],
    ['machine.job', 'list'],
    ['machine.lease', 'get'],
    ...['identify', 'inspect', 'read', 'list', 'search'].map((action) => [
      'machine.workspace',
      action,
    ]),
    ['machine.service', 'status'],
    ['machine.task', 'status'],
  ];
  for (const [name, action] of readonly) {
    const res = await request(f.url, {
      token: 'reader',
      session,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name, arguments: { device_id: 'remote-device', action } },
      },
    });
    assert.equal(res.status, 200, `${name}/${action}`);
  }
  assert.equal(forwarded.length, readonly.length);
  for (const [name, action] of [
    ['machine.run'],
    ['machine.screenshot'],
    ['machine.workspace', 'patch'],
    ['machine.service', 'restart'],
    ['machine.task', 'start'],
    ['machine.job', 'cancel'],
    ['machine.lease', 'acquire'],
  ]) {
    const res = await request(f.url, {
      token: 'reader',
      session,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name, arguments: { device_id: 'remote-device', action } },
      },
    });
    assert.equal(res.status, 200, `${name}/${action}`);
    const body = await res.json();
    assert.equal(body.id, 2, `${name}/${action}`);
    assert.equal(body.result.isError, true, `${name}/${action}`);
    assert.ok(Array.isArray(body.result._meta?.['mcp/www_authenticate']), `${name}/${action}`);
    assert.match(body.result._meta['mcp/www_authenticate'][0], /insufficient_scope/);
    assert.match(body.result._meta['mcp/www_authenticate'][0], /resource_metadata=/);
  }
  for (const [name, action, expectedCode] of [
    ['machine.workspace', 'unknown', -32602],
    ['unknown.tool', undefined, -32601],
  ]) {
    const res = await request(f.url, {
      token: 'reader',
      session,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name, arguments: { device_id: 'remote-device', action } },
      },
    });
    assert.equal(res.status, 200, `${name}/${action}`);
    assert.equal(res.headers.get('www-authenticate'), null, `${name}/${action}`);
    const body = await res.json();
    assert.equal(body.id, 2, `${name}/${action}`);
    assert.equal(body.error.code, expectedCode, `${name}/${action}`);
  }
  assert.equal(forwarded.length, readonly.length);
});

test('tools/call insufficient scope returns JSON-RPC _meta["mcp/www_authenticate"] while non-tools/call and unauthenticated retain HTTP 401/403', async (t) => {
  const f = await fixture(t, {
    response: (token) => {
      if (token === 'reader') return active('reader', 'commander:read');
      if (token === 'no-read') return active('reader', 'commander:execute');
      return { active: false };
    },
  });

  // Unauthenticated request retains HTTP 401 with WWW-Authenticate header.
  const unauth = await request(f.url, { body: initialize });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate'), /resource_metadata=/);

  // Token missing base commander:read retains HTTP 403.
  const noRead = await request(f.url, { token: 'no-read', body: initialize });
  assert.equal(noRead.status, 403);
  assert.match(noRead.headers.get('www-authenticate'), /insufficient_scope/);

  const session = await f.start('reader');

  // tools/call with commander:read calling an execute tool returns HTTP 200 JSON-RPC
  // tool-level challenge in _meta["mcp/www_authenticate"].
  const toolDenied = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { device_id: 'oauth-device' } },
    },
  });
  assert.equal(toolDenied.status, 200);
  const toolBody = await toolDenied.json();
  assert.equal(toolBody.jsonrpc, '2.0');
  assert.equal(toolBody.id, 42);
  assert.equal(toolBody.result.isError, true);
  assert.equal(toolBody.result.content[0].type, 'text');
  assert.match(toolBody.result.content[0].text, /commander:execute/);
  const challenges = toolBody.result._meta?.['mcp/www_authenticate'];
  assert.ok(Array.isArray(challenges) && challenges.length === 1);
  assert.match(challenges[0], /insufficient_scope/);
  assert.match(challenges[0], /resource_metadata=/);
  assert.match(challenges[0], /scope="commander:read commander:execute"/);

  // Unsupported MCP methods, unknown tools, and invalid actions reach handleRpc()
  // instead of triggering HTTP 403 insufficient_scope step-up loops.
  const unsupportedMethod = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 43,
      method: 'prompts/list',
      params: {},
    },
  });
  assert.equal(unsupportedMethod.status, 200);
  assert.equal(unsupportedMethod.headers.get('www-authenticate'), null);
  const unsupportedBody = await unsupportedMethod.json();
  assert.equal(unsupportedBody.id, 43);
  assert.equal(unsupportedBody.error.code, -32601);

  const unsupportedNotification = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      method: 'notifications/unknown',
      params: {},
    },
  });
  assert.equal(unsupportedNotification.status, 202);
  assert.equal(await unsupportedNotification.text(), '');

  const unknownTool = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 44,
      method: 'tools/call',
      params: { name: 'nonexistent.tool', arguments: {} },
    },
  });
  assert.equal(unknownTool.status, 200);
  const unknownToolBody = await unknownTool.json();
  assert.equal(unknownToolBody.id, 44);
  assert.equal(unknownToolBody.error.code, -32601);

  const invalidAction = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 45,
      method: 'tools/call',
      params: { name: 'machine.job', arguments: { device_id: 'oauth-device', action: 'bogus' } },
    },
  });
  assert.equal(invalidAction.status, 200);
  const invalidActionBody = await invalidAction.json();
  assert.equal(invalidActionBody.id, 45);
  assert.equal(invalidActionBody.error.code, -32602);
});

test('missing commander:read still fails closed with HTTP 403 insufficient_scope before method classification', async (t) => {
  const f = await fixture(t, {
    response: () => active('alice', 'commander:execute'),
  });
  const res = await request(f.url, {
    token: 'no-read',
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'prompts/list',
      params: {},
    },
  });
  assert.equal(res.status, 403);
  assert.match(res.headers.get('www-authenticate'), /insufficient_scope/);
  assert.match(res.headers.get('www-authenticate'), /scope="commander:read"/);
});

test('unclassified catalog tools fail closed with HTTP 403 and omit WWW-Authenticate', async (t) => {
  const f = await fixture(t, {
    response: () => active('alice', 'commander:read commander:execute'),
    classifyOAuthOperation: (message, catalog) => {
      if (message?.method === 'tools/call' && message.params?.name === 'unclassified.tool') {
        return { status: 'unclassified_tool' };
      }
      return classifyOAuthOperation(message, catalog);
    },
  });
  const session = await f.start();
  const res = await request(f.url, {
    token: 'alice',
    session,
    body: {
      jsonrpc: '2.0',
      id: 50,
      method: 'tools/call',
      params: { name: 'unclassified.tool', arguments: {} },
    },
  });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('www-authenticate'), null);
  assert.deepEqual(await res.json(), { error: 'unsupported OAuth operation' });
});

test('introspection denies wrong resource, plane, expiry and malformed active results', async () => {
  for (const result of [
    { active: false },
    active('alice', 'commander:read', { aud: 'https://other.example/mcp' }),
    active('alice', 'commander:read', { plane: 'public' }),
    active('alice', 'commander:read', { exp: 0 }),
    active('', 'commander:read'),
    active('alice', 'commander:read', { exp: '123' }),
    active('alice', 'commander:read', { aud: [RESOURCE, 'https://other.example/mcp'] }),
    null,
  ]) {
    const auth = createOAuthAuthenticator(
      oauthOptions({ fetchImpl: async () => Response.json(result) })
    );
    await assert.rejects(auth.authenticate('Bearer sample'), { status: 401 });
  }
});

test('introspection transport failures fail closed without exposing credentials', async () => {
  for (const fetchImpl of [
    async () => {
      throw new Error(SERVICE_TOKEN);
    },
    async () => new Response(SERVICE_TOKEN, { status: 500 }),
    async () => new Response('not-json'),
    async () => new Response(' '.repeat(17000)),
    async () =>
      new Response(null, { status: 302, headers: { Location: 'https://attacker.example' } }),
  ]) {
    const auth = createOAuthAuthenticator(oauthOptions({ fetchImpl }));
    await assert.rejects(
      auth.authenticate('Bearer sample'),
      (error) => error.status === 503 && !error.message.includes(SERVICE_TOKEN)
    );
  }
  let called = false;
  const auth = createOAuthAuthenticator(
    oauthOptions({
      fetchImpl: async () => {
        called = true;
      },
    })
  );
  for (const header of [undefined, 'Basic sample', 'Bearer a b', `Bearer ${'a'.repeat(8193)}`]) {
    await assert.rejects(auth.authenticate(header), { status: 401 });
  }
  assert.equal(called, false);
});

test('introspection revalidates every request by default', async () => {
  let calls = 0;
  const auth = createOAuthAuthenticator(
    oauthOptions({
      fetchImpl: async () => {
        calls += 1;
        return Response.json(active());
      },
    })
  );
  await auth.authenticate('Bearer sample');
  await auth.authenticate('Bearer sample');
  assert.equal(calls, 2);
});

test('introspection cache bounds revalidation to the configured TTL', async () => {
  let clock = 1_000_000;
  let calls = 0;
  const auth = createOAuthAuthenticator(
    oauthOptions({
      now: () => clock,
      introspectionCacheTtlMs: 15000,
      fetchImpl: async () => {
        calls += 1;
        return Response.json(
          active('alice', 'commander:read', {
            exp: Math.floor(clock / 1000) + 600,
          })
        );
      },
    })
  );
  await auth.authenticate('Bearer sample');
  await auth.authenticate('Bearer sample');
  assert.equal(calls, 1);
  clock += 16000;
  await auth.authenticate('Bearer sample');
  assert.equal(calls, 2);
  await auth.authenticate('Bearer sample');
  assert.equal(calls, 2);
});

test('token expiry bounds the introspection cache entry', async () => {
  let clock = 1_000_000;
  let calls = 0;
  const auth = createOAuthAuthenticator(
    oauthOptions({
      now: () => clock,
      introspectionCacheTtlMs: 15000,
      fetchImpl: async () => {
        calls += 1;
        return Response.json(
          active('alice', 'commander:read', {
            exp: Math.floor(clock / 1000) + 5,
          })
        );
      },
    })
  );
  await auth.authenticate('Bearer sample');
  clock += 6000;
  await auth.authenticate('Bearer sample');
  assert.equal(calls, 2);
});

test('negative introspection cache bounds denial and never caches 503', async () => {
  let clock = 1_000_000;
  let calls = 0;
  let result = { active: false };
  const auth = createOAuthAuthenticator(
    oauthOptions({
      now: () => clock,
      introspectionNegativeCacheTtlMs: 5000,
      fetchImpl: async () => {
        calls += 1;
        return Response.json(result, { status: result === 'fail' ? 500 : 200 });
      },
    })
  );
  await assert.rejects(auth.authenticate('Bearer sample'), { status: 401 });
  await assert.rejects(auth.authenticate('Bearer sample'), { status: 401 });
  assert.equal(calls, 1);
  clock += 6000;
  await assert.rejects(auth.authenticate('Bearer sample'), { status: 401 });
  assert.equal(calls, 2);
  clock += 6000;
  result = 'fail';
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(auth.authenticate('Bearer sample'), { status: 503 });
  }
  assert.equal(calls, 4);
});

test('concurrent introspection for one token shares a single request', async () => {
  let calls = 0;
  const auth = createOAuthAuthenticator(
    oauthOptions({
      introspectionCacheTtlMs: 15000,
      fetchImpl: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return Response.json(active());
      },
    })
  );
  const identities = await Promise.all([
    auth.authenticate('Bearer sample'),
    auth.authenticate('Bearer sample'),
    auth.authenticate('Bearer sample'),
  ]);
  assert.equal(calls, 1);
  assert.equal(identities[0], identities[1]);
  assert.equal(identities[1], identities[2]);
});

test('configured cross-origin HTTPS introspection is provider-neutral and explicit', async () => {
  const calls = [];
  const auth = createOAuthAuthenticator(
    oauthOptions({
      introspectionUrl: 'https://tokens.example/v1/introspect',
      fetchImpl: async (url) => {
        calls.push(url);
        return Response.json(active());
      },
    })
  );
  assert.equal((await auth.authenticate('Bearer sample')).sub, 'alice');
  assert.deepEqual(calls, ['https://tokens.example/v1/introspect']);
});

test('invalid OAuth configuration cannot create an accidentally open gateway', () => {
  for (const override of [
    { resource: 'http://commander.example/mcp' },
    { authorizationServer: 'https://user:pass@identity.example' },
    { introspectionUrl: 'http://identity.example/introspect' },
    { introspectionUrl: 'https://user:pass@tokens.example/introspect' },
    { introspectionUrl: 'https://tokens.example/introspect?target=commander' },
    { introspectionUrl: 'https://tokens.example/introspect#fragment' },
    { serviceToken: null },
    { plane: '' },
    { timeoutMs: 0 },
    { jwksUrl: 'https://identity.example/jwks.json' },
  ]) {
    assert.throws(
      () =>
        createGateway({
          deviceId: 'oauth-device',
          cwd: os.tmpdir(),
          oauth: oauthOptions(override),
        }),
      { name: 'GatewayAuthError' }
    );
  }
});

test('scope contract classifies operations and denies new unclassified tools even with execute scope', () => {
  const catalog = [
    { name: 'machine.job', annotations: { readOnlyHint: false } },
    { name: 'new.tool', annotations: { readOnlyHint: false } },
    { name: 'readonly.tool', annotations: { readOnlyHint: true } },
  ];
  assert.deepEqual(classifyOAuthOperation({ method: 'prompts/list' }, catalog), {
    status: 'unknown_method',
  });
  assert.deepEqual(
    classifyOAuthOperation({ method: 'tools/call', params: { name: 'missing.tool' } }, catalog),
    { status: 'unknown_tool' }
  );
  assert.deepEqual(
    classifyOAuthOperation(
      { method: 'tools/call', params: { name: 'machine.job', arguments: { action: 'bogus' } } },
      catalog
    ),
    { status: 'unknown_action' }
  );
  assert.deepEqual(
    classifyOAuthOperation({ method: 'tools/call', params: { name: 'new.tool' } }, catalog),
    { status: 'unclassified_tool' }
  );
  assert.deepEqual(
    classifyOAuthOperation({ method: 'tools/call', params: { name: 'readonly.tool' } }, catalog),
    { status: 'allowed', scopes: ['commander:read'] }
  );

  const request = { method: 'tools/call', params: { name: 'new.tool' } };
  assert.equal(
    requiredOAuthScopes(request, [{ name: 'new.tool', annotations: { readOnlyHint: false } }]),
    null
  );
  assert.deepEqual(
    requiredOAuthScopes(request, [{ name: 'new.tool', annotations: { readOnlyHint: true } }]),
    ['commander:read']
  );
});

test('request policy identities do not change shared policy or each other', () => {
  const base = Policy.forMcp({
    principal: { id: 'base', kind: 'mcp' },
    allowedDirectories: [os.tmpdir()],
  });
  const alice = base.lease({ principal: { id: 'alice', kind: 'oauth' } });
  const bob = base.lease({ principal: { id: 'bob', kind: 'oauth' } });
  assert.equal(base.principal.id, 'base');
  assert.equal(alice.principal.id, 'alice');
  assert.equal(bob.principal.id, 'bob');
  assert.deepEqual(alice.capabilities, base.capabilities);
  assert.equal(alice._limiter, base._limiter);
});

test('introspection deadline and HTTP failures cannot admit a request', async (t) => {
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const auth = createOAuthAuthenticator(
      oauthOptions({
        timeoutMs: 20,
        fetchImpl: (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      })
    );
    await assert.rejects(auth.authenticate('Bearer sample'), { status: 503 });
  } finally {
    clearTimeout(keepAlive);
  }
  const f = await fixture(t, {
    response: () => {
      throw new Error(SERVICE_TOKEN);
    },
  });
  const result = await request(f.url, { token: 'sample' });
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(await result.text(), new RegExp(SERVICE_TOKEN));
});

test('execute scope still requires base read and Commander execution capabilities', async (t) => {
  const f = await fixture(t, {
    response: (token) =>
      active(
        'alice',
        token === 'execute-only' ? 'commander:execute' : 'commander:read commander:execute'
      ),
    taskPolicy: new Policy({
      capabilities: [`fs.read:${os.tmpdir()}`],
      allowedDirectories: [os.tmpdir()],
    }),
  });
  assert.equal((await request(f.url, { token: 'execute-only' })).status, 403);
  const session = await f.start();
  const res = await request(f.url, {
    token: 'alice',
    session,
    body: {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'machine.run',
        arguments: {
          device_id: 'oauth-device',
          executable: process.execPath,
          argv: ['-e', 'process.exit(91)'],
        },
      },
    },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).error.data.code, 'POLICY_DENIED');
});

test('concurrent executions retain their own audit principal and idempotency namespace', async (t) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-oauth-audit-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const events = [];
  const base = Policy.trusted({
    allowedDirectories: [cwd],
    principal: { id: 'base', kind: 'mcp' },
  });
  const supervisor = new JobSupervisor({
    device_id: 'oauth-device',
    policy: base,
    auditStore: {
      append(event) {
        events.push(event);
        return { audit_id: `aud_${events.length}` };
      },
    },
  });
  const f = await fixture(t, {
    cwd,
    taskPolicy: base,
    taskSupervisor: supervisor,
    response: (token) => active(token),
  });
  const [aliceSession, bobSession] = await Promise.all([f.start('alice'), f.start('bob')]);
  const body = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'machine.run',
      arguments: {
        device_id: 'oauth-device',
        session_id: 'exec-session',
        request_id: 'shared-request',
        idempotency_key: 'shared-key',
        executable: process.execPath,
        argv: ['-e', 'setTimeout(() => process.stdout.write("ok"), 20)'],
      },
    },
  };
  for (const result of await Promise.all([
    request(f.url, { token: 'alice', session: aliceSession, body }),
    request(f.url, { token: 'bob', session: bobSession, body }),
  ])) {
    const payload = await result.json();
    assert.equal(payload.result?.structuredContent?.stdout, 'ok', JSON.stringify(payload));
  }
  for (const type of ['gateway.request', 'job.result']) {
    assert.deepEqual(
      events
        .filter((event) => event.type === type)
        .map((event) => event.principal)
        .sort(),
      ['oauth:["internal","alice"]', 'oauth:["internal","bob"]']
    );
  }
  assert.equal(base.principal.id, 'base');
  const cached = await request(f.url, { token: 'alice', session: aliceSession, body });
  assert.equal((await cached.json()).result._meta.request_identity.from_cache, true);
  assert.equal(events.filter((event) => event.type === 'job.result').length, 2);
});

test('scoped file and service policies retain their original restrictions', async (t) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-oauth-policy-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const base = new Policy({
    capabilities: [`fs.read:${cwd}`],
    allowedDirectories: [cwd],
    principal: { id: 'base', kind: 'mcp' },
  });
  const files = new FileEngine({
    allowedDirectories: [cwd],
    snapshotDir: path.join(cwd, 'snapshots'),
    cwd,
    policy: base,
  });
  const scoped = files.withPolicy(base.lease({ principal: { id: 'alice', kind: 'oauth' } }));
  assert.equal(scoped.resolve(path.join(cwd, 'file'), 'read'), path.join(cwd, 'file'));
  assert.throws(() => scoped.resolve(path.join(cwd, 'file'), 'write'), {
    name: 'PolicyDeniedError',
  });
  assert.equal(files.policy.principal.id, 'base');
  const service = new SystemdServiceController({ policy: base, systemctlPath: '/must-not-run' });
  await assert.rejects(
    () => service.execute({ unit: 'test.service', principal: { id: 'alice', kind: 'oauth' } }),
    { name: 'PolicyDeniedError' }
  );
  assert.equal(service.policy.principal.id, 'base');
});

test('OAuth admission appends a valid durable Commander audit address', async (t) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-oauth-durable-'));
  const supervisor = new JobSupervisor({ device_id: 'oauth-device', persistDir: cwd });
  const f = await fixture(t, {
    cwd,
    taskSupervisor: supervisor,
    response: () => active('reader', 'commander:read'),
  });
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const session = await f.start('reader');
  const result = await request(f.url, {
    token: 'reader',
    session,
    body: {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'machine.job', arguments: { device_id: 'oauth-device', action: 'list' } },
    },
  });
  const payload = await result.json();
  assert.deepEqual(payload.result?.structuredContent?.jobs, [], JSON.stringify(payload));
  assert.equal(supervisor.auditStore.head().principal, 'oauth:["internal","reader"]');
  assert.equal(supervisor.auditStore.head().type, 'gateway.request');
});

function jwtClaims(sub = 'alice', extra = {}) {
  return {
    iss: ISSUER,
    aud: RESOURCE,
    sub,
    plane: 'internal',
    scope: 'commander:read commander:execute',
    exp: Math.floor(Date.now() / 1000) + 300,
    ...extra,
  };
}

test('JWKS authenticator admits a resource-bound RS256 token and rejects the wrong audience', async (t) => {
  const pair = rsaJwkPair();
  const jwks = { keys: [pair.jwk] };
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks,
  });
  assert.equal(auth.mode, 'jwks');
  const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid });
  const identity = await auth.authenticate(`Bearer ${token}`);
  assert.equal(identity.sub, 'alice');
  assert.equal(identity.kind, 'oauth');
  await assert.rejects(
    auth.authenticate(
      `Bearer ${signRs256(jwtClaims('alice', { aud: 'https://other.example/mcp' }), pair.privateKey, { kid: pair.kid })}`
    ),
    { status: 401 }
  );
  await assert.rejects(
    auth.authenticate(
      `Bearer ${signRs256(jwtClaims('alice', { exp: Math.floor(Date.now() / 1000) - 10 }), pair.privateKey, { kid: pair.kid })}`
    ),
    { status: 401 }
  );
  const gateway = createGateway({
    deviceId: 'oauth-device',
    cwd: os.tmpdir(),
    oauth: {
      resource: RESOURCE,
      authorizationServer: ISSUER,
      plane: 'internal',
      jwks,
    },
  });
  const address = await gateway.listen();
  t.after(() => gateway.close());
  const admitted = await request(address.url, { token });
  assert.equal(admitted.status, 200);
  assert.match(
    (await request(address.url)).headers.get('www-authenticate'),
    /resource_metadata="https:\/\/commander.example\/\.well-known\/oauth-protected-resource\/mcp"/
  );
});

test('explicit JWKS URL is fetched without discovery and fails closed on transport errors', async () => {
  const pair = rsaJwkPair();
  const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid });
  const calls = [];
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwksUrl: `${ISSUER}/jwks.json`,
    fetchImpl: async (url) => {
      calls.push(url);
      assert.equal(url, `${ISSUER}/jwks.json`);
      return Response.json({ keys: [pair.jwk] });
    },
  });
  assert.equal((await auth.authenticate(`Bearer ${token}`)).sub, 'alice');
  assert.equal(calls.length, 1);
  const down = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwksUrl: `${ISSUER}/jwks.json`,
    fetchImpl: async () => new Response('no', { status: 500 }),
  });
  await assert.rejects(down.authenticate(`Bearer ${token}`), { status: 503 });
});

test('JWKS authentication enforces bounded clock-skew leeway on nbf and iat while keeping exp strict', async () => {
  const pair = rsaJwkPair();
  const seconds = Math.floor(Date.now() / 1000);
  const makeAuth = (clockSkewSeconds) =>
    createOAuthAuthenticator({
      resource: RESOURCE,
      authorizationServer: ISSUER,
      plane: 'internal',
      jwks: { keys: [pair.jwk] },
      now: () => seconds * 1000,
      ...(clockSkewSeconds !== undefined ? { clockSkewSeconds } : {}),
    });

  // Default 30-second clock-skew leeway on nbf and iat.
  const defaultAuth = makeAuth(undefined);
  const tokenWith = (overrides) =>
    signRs256(jwtClaims('alice', { exp: seconds + 7200, ...overrides }), pair.privateKey, {
      kid: pair.kid,
    });
  for (const nbf of [seconds, seconds - 1, seconds + 1, seconds + 30, undefined]) {
    assert.equal((await defaultAuth.authenticate(`Bearer ${tokenWith({ nbf })}`)).sub, 'alice');
  }
  for (const nbf of [seconds + 31, seconds + 3600, String(seconds), null, false, {}]) {
    await assert.rejects(defaultAuth.authenticate(`Bearer ${tokenWith({ nbf })}`), { status: 401 });
  }
  for (const iat of [seconds, seconds - 1, seconds + 1, seconds + 30, undefined]) {
    assert.equal((await defaultAuth.authenticate(`Bearer ${tokenWith({ iat })}`)).sub, 'alice');
  }
  for (const iat of [seconds + 31, seconds + 3600, String(seconds), null, false, {}]) {
    await assert.rejects(defaultAuth.authenticate(`Bearer ${tokenWith({ iat })}`), { status: 401 });
  }
  // exp remains strictly enforced (exp <= nowSeconds is rejected even with leeway).
  await assert.rejects(defaultAuth.authenticate(`Bearer ${tokenWith({ exp: seconds })}`), {
    status: 401,
  });
  assert.equal(
    (await defaultAuth.authenticate(`Bearer ${tokenWith({ exp: seconds + 1 })}`)).sub,
    'alice'
  );

  // Strict mode (clockSkewSeconds: 0) rejects any future nbf or iat.
  const strictAuth = makeAuth(0);
  await assert.rejects(strictAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds + 1 })}`), {
    status: 401,
  });
  await assert.rejects(strictAuth.authenticate(`Bearer ${tokenWith({ iat: seconds + 1 })}`), {
    status: 401,
  });
  assert.equal(
    (await strictAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds, iat: seconds })}`)).sub,
    'alice'
  );

  // Upper bound (clockSkewSeconds: 300) is accepted; out-of-range or non-integer values throw GatewayAuthError.
  const maxSkewAuth = makeAuth(300);
  assert.equal(
    (await maxSkewAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds + 300 })}`)).sub,
    'alice'
  );
  await assert.rejects(maxSkewAuth.authenticate(`Bearer ${tokenWith({ nbf: seconds + 301 })}`), {
    status: 401,
  });
  for (const invalid of [-1, 301, 1.5, '30', null, NaN, Infinity]) {
    assert.throws(() => makeAuth(invalid), { name: 'GatewayAuthError' });
  }
});

test('OAuth accepts case-insensitive Bearer schemes without changing token bytes', async () => {
  const seen = [];
  const token = 'Opaque.Case-Sensitive_token~+/=';
  const auth = createOAuthAuthenticator(
    oauthOptions({
      fetchImpl: async (_url, init) => {
        seen.push(JSON.parse(init.body).token);
        return Response.json(active());
      },
    })
  );
  for (const scheme of ['Bearer', 'bearer', 'BEARER', 'bEaReR  ']) {
    assert.equal((await auth.authenticate(`${scheme} ${token}`)).sub, 'alice');
  }
  assert.deepEqual(seen, [token, token, token, token]);
  for (const invalid of [
    'Bearer\tsample',
    'Bearer a b',
    'Bearer sample\n',
    'Bearer a,b',
    'Bearer a=b',
    'Bearer é',
  ]) {
    await assert.rejects(auth.authenticate(invalid), { status: 401 });
  }
  assert.equal(seen.length, 4, 'malformed credentials never reach introspection');
});

test('validated identities expose actual token expiry without changing session ownership', async () => {
  const seconds = Math.floor(Date.now() / 1000);
  const claims = active('alice', 'commander:read', { exp: seconds + 90, expiresAt: 1 });
  const introspection = createOAuthAuthenticator(
    oauthOptions({
      fetchImpl: async () => Response.json(claims),
    })
  );
  const introspected = await introspection.authenticate('Bearer sample');
  assert.equal(introspected.expiresAt, claims.exp * 1000);

  const pair = rsaJwkPair();
  const jwt = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [pair.jwk] },
  });
  const signed = await jwt.authenticate(
    `Bearer ${signRs256(jwtClaims('alice', { exp: seconds + 120, expiresAt: 1 }), pair.privateKey, {
      kid: pair.kid,
    })}`
  );
  assert.equal(signed.expiresAt, (seconds + 120) * 1000);
  assert.equal(sameGatewayIdentity(introspected, signed), true);
  assert.equal(sameGatewayIdentity(introspected, { ...signed, sub: 'bob' }), false);
  assert.ok(Object.isFrozen(introspected));
});

test('JWT verification only admits a unique signing key with verification usage', async () => {
  const pair = rsaJwkPair();
  const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid });
  for (const keys of [
    [{ ...pair.jwk, use: 'enc' }],
    [{ ...pair.jwk, key_ops: ['sign'] }],
    [{ ...pair.jwk, key_ops: [] }],
    [{ ...pair.jwk, key_ops: 'verify' }],
    [pair.jwk, { ...pair.jwk }],
  ]) {
    const auth = createOAuthAuthenticator({
      resource: RESOURCE,
      authorizationServer: ISSUER,
      plane: 'internal',
      jwks: { keys },
    });
    await assert.rejects(auth.authenticate(`Bearer ${token}`), { status: 401 });
  }
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwks: { keys: [null, { ...pair.jwk, use: 'enc' }, { ...pair.jwk, key_ops: ['verify'] }] },
  });
  assert.equal((await auth.authenticate(`Bearer ${token}`)).sub, 'alice');
});

test('JWT critical extensions and malformed tokens are rejected before JWKS egress', async () => {
  const pair = rsaJwkPair();
  let calls = 0;
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwksUrl: `${ISSUER}/jwks.json`,
    fetchImpl: async () => {
      calls += 1;
      return Response.json({ keys: [pair.jwk] });
    },
  });
  const headers = [
    { crit: ['delegation'], delegation: 'unsupported' },
    { crit: [] },
    { crit: null },
    { b64: false },
    { kid: 42 },
    { kid: '' },
  ];
  for (const header of headers) {
    const token = signRs256(jwtClaims(), pair.privateKey, { kid: pair.kid, header });
    await assert.rejects(auth.authenticate(`Bearer ${token}`), { status: 401 });
  }
  await assert.rejects(auth.authenticate('Bearer not-a-jwt'), { status: 401 });
  assert.equal(calls, 0);
  // Unmarked private headers do not select new egress or change authorization.
  const ordinary = signRs256(jwtClaims(), pair.privateKey, {
    kid: pair.kid,
    header: { unrelated: 'ignored', jku: 'https://untrusted.example/keys' },
  });
  assert.equal((await auth.authenticate(`Bearer ${ordinary}`)).sub, 'alice');
  assert.equal(calls, 1);
});

test('JWKS cache shares initial fetch and refreshes once for a newly rotated signing key', async () => {
  const oldKey = rsaJwkPair('old-key');
  const newKey = rsaJwkPair('new-key');
  const missingKey = rsaJwkPair('unknown-key');
  let clock = Date.now();
  let calls = 0;
  let keys = [oldKey.jwk];
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwksUrl: `${ISSUER}/jwks.json`,
    now: () => clock,
    fetchImpl: async (_url, init) => {
      calls += 1;
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, undefined, 'no user credential is sent to JWKS');
      await new Promise((resolve) => setTimeout(resolve, 10));
      return Response.json({ keys });
    },
  });
  const oldToken = signRs256(jwtClaims(), oldKey.privateKey, { kid: oldKey.kid });
  const newToken = signRs256(jwtClaims(), newKey.privateKey, { kid: newKey.kid });
  const missingToken = signRs256(jwtClaims(), missingKey.privateKey, { kid: missingKey.kid });
  await Promise.all(Array.from({ length: 3 }, () => auth.authenticate(`Bearer ${oldToken}`)));
  assert.equal(calls, 1);
  keys = [oldKey.jwk, newKey.jwk];
  const rotated = await Promise.all(
    Array.from({ length: 3 }, () => auth.authenticate(`Bearer ${newToken}`))
  );
  assert.ok(rotated.every((identity) => identity.sub === 'alice'));
  assert.equal(calls, 2, 'one early refresh admits the rotated key');
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(auth.authenticate(`Bearer ${missingToken}`), { status: 401 });
  }
  assert.equal(calls, 2, 'unknown kids cannot force a fetch per request');
  clock += 30_001;
  await assert.rejects(auth.authenticate(`Bearer ${missingToken}`), { status: 401 });
  assert.equal(calls, 3, 'the bounded refresh window can recover later rotations');
});

test('failed signing-key refresh never authorizes an unknown key or extends cached expiry', async () => {
  const oldKey = rsaJwkPair('old-key');
  const newKey = rsaJwkPair('new-key');
  let clock = Date.now();
  let failed = false;
  const auth = createOAuthAuthenticator({
    resource: RESOURCE,
    authorizationServer: ISSUER,
    plane: 'internal',
    jwksUrl: `${ISSUER}/jwks.json`,
    now: () => clock,
    fetchImpl: async () =>
      failed ? new Response('unavailable', { status: 503 }) : Response.json({ keys: [oldKey.jwk] }),
  });
  const oldToken = signRs256(jwtClaims(), oldKey.privateKey, { kid: oldKey.kid });
  const newToken = signRs256(jwtClaims(), newKey.privateKey, { kid: newKey.kid });
  await auth.authenticate(`Bearer ${oldToken}`);
  failed = true;
  await assert.rejects(auth.authenticate(`Bearer ${newToken}`), { status: 503 });
  assert.equal((await auth.authenticate(`Bearer ${oldToken}`)).sub, 'alice');
  clock += 60_001;
  await assert.rejects(auth.authenticate(`Bearer ${oldToken}`), { status: 503 });
});

test('unexpected handler errors return a generic JSON-RPC error, never err.message', async (t) => {
  // The workspace file engine is built per authenticated request; a throwing
  // withPolicy makes every handleRpc call throw an unexpected error, which
  // the /mcp boundary must translate to the generic -32603 'Internal error'
  // instead of echoing the raw message (CWE-209).
  const explodingEngine = {
    policy: { lease: () => ({}) },
    withPolicy: () => {
      throw new Error('INTERNAL-DETAIL /etc/chefgroep/secret-path');
    },
  };
  const fx = await fixture(t, { workspaceFileEngine: explodingEngine });
  const session = await fx.start();
  const res = await request(fx.url, {
    token: 'alice',
    session,
    body: { jsonrpc: '2.0', id: 'boom', method: 'ping' },
  });
  assert.equal(res.status, 200);
  const reply = await res.json();
  assert.equal(reply.id, 'boom');
  assert.equal(reply.error.code, -32603);
  assert.equal(reply.error.message, 'Internal error');
  assert.equal(reply.error.message.includes('INTERNAL-DETAIL'), false);
});
