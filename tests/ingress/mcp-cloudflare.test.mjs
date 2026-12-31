import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { rsaJwkPair, signRs256 } from '../../packages/gateway/src/jwt.mjs';
import {
  GATEWAY_CONTRACT,
  SERVER_NAME,
  SERVER_VERSION,
  surfaceHealth,
} from '../../packages/mcp-cloudflare/src/contract.mjs';
import { createChefGroepAuthenticator } from '../../packages/mcp-cloudflare/src/chef-auth.mjs';
import { LOCAL_ACTION_DISABLED } from '../../packages/mcp-cloudflare/src/local-action.mjs';
import {
  MCP_MAX_REQUEST_BYTES,
  TOOLS,
  localActionResponse,
  workerFetch,
} from '../../packages/mcp-cloudflare/src/server.mjs';

const RESOURCE = 'https://commander.test/mcp';
const ISSUER = 'https://auth.test';
const PLANE = 'internal';
const signingKey = rsaJwkPair('chef-auth-test');

const HOST = '127.0.0.1:8788';
const WRANGLER_CONFIG = new URL('../../packages/mcp-cloudflare/wrangler.jsonc', import.meta.url);
const ROOT_PACKAGE = new URL('../../package.json', import.meta.url);
const ROOT_LOCK = new URL('../../package-lock.json', import.meta.url);
const CLOUDFLARE_PACKAGE = new URL('../../packages/mcp-cloudflare/package.json', import.meta.url);
const CLOUDFLARE_LOCK = new URL('../../packages/mcp-cloudflare/package-lock.json', import.meta.url);

test('Cloudflare MCP advertises the first-party manifest version', async () => {
  const rootPackage = JSON.parse(await readFile(ROOT_PACKAGE, 'utf8'));
  const surfacePackage = JSON.parse(
    await readFile(new URL('../../packages/mcp-cloudflare/package.json', import.meta.url), 'utf8')
  );
  assert.equal(SERVER_VERSION, rootPackage.version);
  assert.equal(SERVER_VERSION, surfacePackage.version);
  assert.equal(surfaceHealth().version, SERVER_VERSION);
});

function parseRpc(text, contentType) {
  if ((contentType || '').includes('text/event-stream')) {
    const lines = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6));
    assert.ok(lines.length > 0, text);
    return JSON.parse(lines[lines.length - 1]);
  }
  return JSON.parse(text);
}

function authEnv(overrides = {}) {
  return {
    COMMANDER_OAUTH_RESOURCE: RESOURCE,
    COMMANDER_OAUTH_AUTHORIZATION_SERVER: ISSUER,
    COMMANDER_OAUTH_PLANE: PLANE,
    COMMANDER_OAUTH_JWKS: { keys: [signingKey.jwk] },
    ...overrides,
  };
}

function bearer(scope = 'commander:read commander:execute', claims = {}) {
  const token = signRs256(
    {
      iss: ISSUER,
      aud: RESOURCE,
      plane: PLANE,
      sub: 'operator',
      scope,
      exp: Math.floor(Date.now() / 1000) + 600,
      ...claims,
    },
    signingKey.privateKey,
    { kid: signingKey.kid }
  );
  return `Bearer ${token}`;
}

async function postMcp(
  body,
  contentType = 'application/json',
  { authorization, env = {}, url = 'http://127.0.0.1:8788/mcp', origin } = {}
) {
  const parsedUrl = new URL(url);
  const headers = {
    host: parsedUrl.host,
    'content-type': contentType,
    accept: 'application/json, text/event-stream',
  };
  if (authorization) headers.authorization = authorization;
  if (origin !== undefined) headers.origin = origin;
  const response = await workerFetch(
    new Request(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    env,
    {}
  );
  const text = await response.text();
  return {
    response,
    text,
    message: text ? parseRpc(text, response.headers.get('content-type')) : null,
  };
}

test('gateway contract is the documented loopback bind and carries no secrets', () => {
  assert.equal(GATEWAY_CONTRACT.host, '127.0.0.1');
  assert.equal(GATEWAY_CONTRACT.port, 18791);
  assert.equal(GATEWAY_CONTRACT.loopback_only, true);
  assert.equal(GATEWAY_CONTRACT.public_bind, false);
  assert.equal(GATEWAY_CONTRACT.secrets_included, false);
  assert.equal(GATEWAY_CONTRACT.proxies_execution, false);
  assert.equal(GATEWAY_CONTRACT.device_daemon_exposed, false);
  assert.equal(GATEWAY_CONTRACT.launch, 'bash scripts/cloud-agent-gateway.sh');
  const encoded = JSON.stringify(GATEWAY_CONTRACT);
  assert.doesNotMatch(encoded, /Bearer |BEGIN |AKIA/);
  assert.equal(surfaceHealth().name, SERVER_NAME);
  assert.equal(surfaceHealth().secrets_included, false);
});

test('Wrangler disables public workers.dev and preview URLs', async () => {
  const config = await readFile(WRANGLER_CONFIG, 'utf8');
  assert.match(config, /"workers_dev"\s*:\s*false/);
  assert.match(config, /"preview_urls"\s*:\s*false/);
  assert.doesNotMatch(config, /"routes?"\s*:/);
});

test('Cloudflare SDK dependencies stay isolated from core production installs', async () => {
  const rootPackage = JSON.parse(await readFile(ROOT_PACKAGE, 'utf8'));
  const rootLock = JSON.parse(await readFile(ROOT_LOCK, 'utf8'));
  const cloudflarePackage = JSON.parse(await readFile(CLOUDFLARE_PACKAGE, 'utf8'));
  const cloudflareLock = JSON.parse(await readFile(CLOUDFLARE_LOCK, 'utf8'));

  assert.equal(rootPackage.workspaces, undefined);
  assert.equal(rootPackage.dependencies.agents, undefined);
  assert.equal(rootPackage.dependencies['@modelcontextprotocol/server'], undefined);
  assert.equal(rootLock.packages['packages/mcp-cloudflare'], undefined);
  assert.equal(rootLock.packages['node_modules/agents'], undefined);
  assert.equal(rootLock.packages['node_modules/@modelcontextprotocol/server'], undefined);
  assert.deepEqual(cloudflareLock.packages[''].dependencies, cloudflarePackage.dependencies);
  assert.deepEqual(cloudflareLock.packages[''].devDependencies, cloudflarePackage.devDependencies);
});

test('tool registration lists Commander facts and authenticated local_action', () => {
  assert.deepEqual(
    TOOLS.map((tool) => tool.name),
    ['commander_health', 'commander_identity', 'gateway_contract', 'local_action']
  );
  for (const tool of TOOLS) {
    assert.equal(typeof tool.call, 'function');
    assert.match(tool.description, /not|Does not|no gateway/i);
  }
  const localAction = TOOLS.find((tool) => tool.name === 'local_action');
  assert.match(localAction.description, /ChefGroep Auth/);
  assert.match(localAction.description, /Authentik OIDC/);
  assert.match(localAction.description, /no authless command path/);
});

test('GET /healthz and / return identity without proxying execution', async () => {
  for (const path of ['/', '/healthz']) {
    const response = await workerFetch(new Request(`http://127.0.0.1:8788${path}`), {}, {});
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.proxies_execution, false);
    assert.equal(body.replaces_commander_gateway, false);
    assert.equal(body.secrets_included, false);
  }
});

test('POST /mcp initializes, lists tools, and returns the gateway contract', async () => {
  const initialized = await postMcp({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'unit', version: '0' },
    },
  });
  assert.equal(initialized.response.status, 200);
  assert.equal(initialized.message.result.protocolVersion, '2025-03-26');
  assert.equal(initialized.message.result.serverInfo.name, SERVER_NAME);
  assert.equal(initialized.message.result.serverInfo.version, SERVER_VERSION);

  const listed = await postMcp({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.equal(listed.response.status, 200);
  const names = listed.message.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    'commander_health',
    'commander_identity',
    'gateway_contract',
    'local_action',
  ]);

  const called = await postMcp({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'gateway_contract', arguments: {} },
  });
  assert.equal(called.response.status, 200);
  const contract = JSON.parse(called.message.result.content[0].text);
  assert.equal(contract.port, 18791);
  assert.equal(contract.host, '127.0.0.1');
  assert.equal(contract.loopback_only, true);
  assert.equal(contract.proxies_execution, false);

  const identity = await postMcp({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'commander_identity', arguments: {} },
  });
  const identityBody = JSON.parse(identity.message.result.content[0].text);
  assert.equal(identityBody.replaces_commander_gateway, false);
  assert.equal(identityBody.public_device_daemon, false);
  assert.ok(identityBody.supported_protocol_versions.includes('2025-03-26'));
  assert.equal(typeof identityBody.latest_protocol_version, 'string');
});

test('POST /mcp rejects shell-shaped arguments and unknown tools', async () => {
  const injected = 'INJECTED_SHELL_TOKEN_9f3a';
  const rejected = await postMcp({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'gateway_contract', arguments: { command: injected } },
  });
  assert.equal(rejected.text.includes(injected), false);
  const failed = rejected.message.error || rejected.message.result?.isError;
  assert.ok(failed, rejected.text);

  const missing = await postMcp({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'machine.run', arguments: { device_id: 'dev', command: injected } },
  });
  assert.equal(missing.text.includes(injected), false);
  assert.ok(missing.message.error || missing.message.result?.isError, missing.text);
  assert.equal(missing.message.result?.content?.[0]?.text?.includes('18791') ?? false, false);
});

test('non-MCP paths are not the gateway', async () => {
  const missing = await workerFetch(new Request('http://127.0.0.1:8788/device'), {}, {});
  assert.equal(missing.status, 404);
});

test('every route rejects non-loopback URLs even when Host is spoofed', async () => {
  for (const path of ['/', '/healthz', '/mcp']) {
    const response = await workerFetch(
      new Request(`https://commander.example${path}`, {
        method: path === '/mcp' ? 'POST' : 'GET',
        headers: {
          host: HOST,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body:
          path === '/mcp'
            ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
            : undefined,
      }),
      {},
      {}
    );
    assert.equal(response.status, 403);
  }
});

test('MCP ingress accepts only bounded JSON POST requests', async () => {
  const get = await workerFetch(new Request('http://127.0.0.1:8788/mcp'), {}, {});
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');

  for (const contentType of ['text/plain', 'application/jsonp', 'application/json-invalid']) {
    const response = await workerFetch(
      new Request('http://127.0.0.1:8788/mcp', {
        method: 'POST',
        headers: {
          'content-type': contentType,
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      }),
      {},
      {}
    );
    assert.equal(response.status, 415, contentType);
  }

  const parameterized = await postMcp(
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    'application/json; charset=utf-8'
  );
  assert.equal(parameterized.response.status, 200);

  const oversized = await workerFetch(
    new Request('http://127.0.0.1:8788/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: 'x'.repeat(MCP_MAX_REQUEST_BYTES + 1),
    }),
    {},
    {}
  );
  assert.equal(oversized.status, 413);
});

test('local_action refuses to run without ChefGroep Auth', async () => {
  const sentinel = 'mcp-did-this';
  const unconfigured = await postMcp({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'local_action', arguments: { command: `printf ${sentinel}` } },
  });
  assert.equal(unconfigured.response.status, 401);
  assert.equal(unconfigured.text.includes(sentinel), false);

  const denied = await postMcp(
    {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'local_action', arguments: { command: `printf ${sentinel}` } },
    },
    'application/json',
    { env: authEnv() }
  );
  assert.equal(denied.response.status, 401);
  assert.equal(denied.text.includes(sentinel), false);
  assert.equal(denied.text.includes('exit_code'), false);

  const readOnly = await postMcp(
    {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'local_action', arguments: { command: `printf ${sentinel}` } },
    },
    'application/json',
    { authorization: bearer('commander:read'), env: authEnv() }
  );
  assert.equal(readOnly.response.status, 403);
  assert.equal(readOnly.text.includes(sentinel), false);

  const direct = await TOOLS.find((tool) => tool.name === 'local_action').call({
    command: `printf ${sentinel}`,
  });
  assert.equal(direct.isError, true);
  assert.equal(direct.content[0].text.includes(sentinel), false);
});

test('local_action denies all actions even with a valid execute token without reflecting input', async () => {
  for (const args of [
    {},
    { command: 'printf command-must-not-run' },
    { command: 'cat /etc/passwd' },
    { command: 'sleep 9999' },
    { command: 'yes unbounded-output' },
    { action: 'machine.run', program: '/usr/bin/python3', argv: ['-c', 'print(1)'] },
    { action: 'health', url: 'http://127.0.0.1:18791/mcp' },
    { command: 'SECRET_SENTINEL_'.repeat(2000) },
    null,
    [],
  ]) {
    const denied = await postMcp(
      {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'local_action', arguments: args },
      },
      'application/json',
      { authorization: bearer(), env: authEnv() }
    );
    assert.equal(denied.response.status, 200);
    assert.equal(denied.message.result.isError, true);
    assert.equal(denied.message.result.content[0].text, LOCAL_ACTION_DISABLED);
    assert.ok(denied.text.length < 256);
    assert.equal(denied.response.headers.get('cache-control'), 'no-store');
  }
});

for (const [name, scope, claims, status] of [
  ['expired', 'commander:read commander:execute', { exp: 1 }, 401],
  ['future', 'commander:read commander:execute', { nbf: 9999999999 }, 401],
  ['wrong audience', 'commander:read commander:execute', { aud: 'https://other.test/mcp' }, 401],
  [
    'multiple audiences',
    'commander:read commander:execute',
    { aud: [RESOURCE, 'https://other.test'] },
    401,
  ],
  ['wrong issuer', 'commander:read commander:execute', { iss: 'https://other.test' }, 401],
  ['wrong plane', 'commander:read commander:execute', { plane: 'public' }, 401],
  ['missing read', 'commander:execute', {}, 403],
  ['wrong scope', 'commander:read commander:execute:extra', {}, 403],
  ['no scopes', '', {}, 403],
]) {
  test(`local_action rejects ${name}`, async () => {
    const denied = await postMcp(
      {
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: { name: 'local_action', arguments: { command: 'SECRET_SENTINEL' } },
      },
      'application/json',
      { authorization: bearer(scope, claims), env: authEnv() }
    );
    assert.equal(denied.response.status, status);
    assert.doesNotMatch(denied.text, /SECRET_SENTINEL|Bearer |exit_code/);
  });
}

test('local_action has no command or arbitrary action input in discovery', async () => {
  const listed = await postMcp({ jsonrpc: '2.0', id: 13, method: 'tools/list', params: {} });
  const schema = listed.message.result.tools.find(
    (tool) => tool.name === 'local_action'
  ).inputSchema;
  assert.deepEqual(schema.properties, {});
  assert.equal(schema.additionalProperties, false);
});

test('JSON-RPC batches invoking local_action require ChefGroep Auth before reaching mcpHandler', async () => {
  const sentinel = 'batch-bypass-sentinel';
  const pureBatch = [
    {
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: { name: 'local_action', arguments: { command: `printf ${sentinel}` } },
    },
  ];
  const mixedBatch = [
    { jsonrpc: '2.0', id: 22, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      id: 23,
      method: 'tools/call',
      params: { name: 'local_action', arguments: { command: `printf ${sentinel}` } },
    },
  ];

  const unconfigured = await postMcp(pureBatch);
  assert.equal(unconfigured.response.status, 401);
  assert.equal(unconfigured.response.headers.get('www-authenticate'), 'Bearer');
  assert.ok(Array.isArray(unconfigured.message));
  assert.equal(unconfigured.message.length, 1);
  assert.equal(unconfigured.message[0].id, 21);
  assert.equal(unconfigured.message[0].error.code, -32001);
  assert.equal(unconfigured.text.includes(sentinel), false);

  const missingToken = await postMcp(mixedBatch, 'application/json', { env: authEnv() });
  assert.equal(missingToken.response.status, 200);
  assert.match(
    missingToken.response.headers.get('www-authenticate') || '',
    /^Bearer resource_metadata="https:\/\/commander\.test\/\.well-known\/oauth-protected-resource\/mcp", error="invalid_token"$/
  );
  assert.ok(Array.isArray(missingToken.message));
  assert.equal(missingToken.message.length, 2);
  const missingList = missingToken.message.find((entry) => entry.id === 22);
  const missingLocal = missingToken.message.find((entry) => entry.id === 23);
  assert.ok(missingList?.result?.tools?.some((tool) => tool.name === 'gateway_contract'));
  assert.equal(missingLocal?.error?.code, -32001);
  assert.equal(missingToken.text.includes(sentinel), false);

  const readOnly = await postMcp(mixedBatch, 'application/json', {
    authorization: bearer('commander:read'),
    env: authEnv(),
  });
  assert.equal(readOnly.response.status, 200);
  assert.match(
    readOnly.response.headers.get('www-authenticate') || '',
    /^Bearer resource_metadata="https:\/\/commander\.test\/\.well-known\/oauth-protected-resource\/mcp", error="insufficient_scope", scope="commander:read commander:execute"$/
  );
  assert.ok(Array.isArray(readOnly.message));
  assert.equal(readOnly.message.length, 2);
  const readOnlyList = readOnly.message.find((entry) => entry.id === 22);
  const readOnlyLocal = readOnly.message.find((entry) => entry.id === 23);
  assert.ok(readOnlyList?.result?.tools?.some((tool) => tool.name === 'gateway_contract'));
  assert.equal(readOnlyLocal?.error?.code, -32003);
  assert.equal(readOnly.text.includes(sentinel), false);

  const authorizedMixed = await postMcp(mixedBatch, 'application/json', {
    authorization: bearer(),
    env: authEnv(),
  });
  assert.notEqual(authorizedMixed.response.status, 401);
  assert.notEqual(authorizedMixed.response.status, 403);
  assert.equal(authorizedMixed.text.includes(sentinel), false);

  const authorizedPure = await postMcp(pureBatch, 'application/json', {
    authorization: bearer(),
    env: authEnv(),
  });
  assert.notEqual(authorizedPure.response.status, 401);
  assert.notEqual(authorizedPure.response.status, 403);
  assert.equal(authorizedPure.text.includes(sentinel), false);
});

test('mixed batch returns JSON-RPC -32603 Internal error for ordinary entries when forwarding fails', async (t) => {
  const originalText = Response.prototype.text;
  let failedOnce = false;
  t.mock.method(Response.prototype, 'text', function mockedText(...args) {
    if (!failedOnce) {
      failedOnce = true;
      return Promise.reject(new Error('simulated mcpHandler response failure'));
    }
    return originalText.apply(this, args);
  });

  const mixedBatch = [
    { jsonrpc: '2.0', id: 24, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: null, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      id: 25,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
  ];

  const result = await postMcp(mixedBatch, 'application/json', { env: authEnv() });
  assert.equal(result.response.status, 401);
  assert.ok(Array.isArray(result.message));
  assert.equal(result.message.length, 2);
  assert.deepEqual(result.message[0], {
    jsonrpc: '2.0',
    id: 24,
    error: { code: -32603, message: 'Internal error' },
  });
  assert.equal(result.message[1].id, 25);
  assert.equal(result.message[1].error.code, -32001);
});

test('JSON-RPC notifications for local_action in batches do not receive a response', async () => {
  const mixedWithNoId = [
    { jsonrpc: '2.0', id: 26, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
  ];
  const mixedWithNullId = [
    { jsonrpc: '2.0', id: 27, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      id: null,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
  ];
  const notificationOnlyBatch = [
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    {
      jsonrpc: '2.0',
      id: null,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
  ];

  const noIdResult = await postMcp(mixedWithNoId, 'application/json', { env: authEnv() });
  assert.equal(noIdResult.response.status, 200);
  assert.ok(Array.isArray(noIdResult.message));
  assert.equal(noIdResult.message.length, 1);
  assert.equal(noIdResult.message[0].id, 26);
  assert.ok(noIdResult.message[0].result?.tools?.some((tool) => tool.name === 'gateway_contract'));

  const nullIdResult = await postMcp(mixedWithNullId, 'application/json', {
    authorization: bearer('commander:read'),
    env: authEnv(),
  });
  assert.equal(nullIdResult.response.status, 200);
  assert.ok(Array.isArray(nullIdResult.message));
  assert.equal(nullIdResult.message.length, 1);
  assert.equal(nullIdResult.message[0].id, 27);
  assert.ok(nullIdResult.message[0].result?.tools?.some((tool) => tool.name === 'gateway_contract'));

  const notifOnlyResult = await postMcp(notificationOnlyBatch, 'application/json', {
    env: authEnv(),
  });
  assert.equal(notifOnlyResult.response.status, 401);
  assert.match(
    notifOnlyResult.response.headers.get('www-authenticate') || '',
    /^Bearer resource_metadata="https:\/\/commander\.test\/\.well-known\/oauth-protected-resource\/mcp", error="invalid_token"$/
  );
  assert.equal(notifOnlyResult.text, '');
  assert.equal(notifOnlyResult.message, null);
});

test('mixed batch returns HTTP 200 when forwarded replies succeed alongside auth errors and error.status otherwise', async () => {
  const mixedSuccessBatch = [
    { jsonrpc: '2.0', id: 28, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      id: 29,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
  ];
  const mixedNoSuccessBatch = [
    { jsonrpc: '2.0', id: 30, method: 'unknown/method', params: {} },
    {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
  ];
  const pureLocalActionBatch = [
    {
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
  ];

  const mixedUnauth = await postMcp(mixedSuccessBatch, 'application/json', { env: authEnv() });
  assert.equal(mixedUnauth.response.status, 200);
  assert.match(
    mixedUnauth.response.headers.get('www-authenticate') || '',
    /^Bearer resource_metadata="https:\/\/commander\.test\/\.well-known\/oauth-protected-resource\/mcp", error="invalid_token"$/
  );
  assert.ok(Array.isArray(mixedUnauth.message));
  assert.equal(mixedUnauth.message.length, 2);
  assert.ok(
    mixedUnauth.message
      .find((entry) => entry.id === 28)
      ?.result?.tools?.some((tool) => tool.name === 'gateway_contract')
  );
  assert.equal(mixedUnauth.message.find((entry) => entry.id === 29)?.error?.code, -32001);

  const mixedForbidden = await postMcp(mixedSuccessBatch, 'application/json', {
    authorization: bearer('commander:read'),
    env: authEnv(),
  });
  assert.equal(mixedForbidden.response.status, 200);
  assert.match(
    mixedForbidden.response.headers.get('www-authenticate') || '',
    /^Bearer resource_metadata="https:\/\/commander\.test\/\.well-known\/oauth-protected-resource\/mcp", error="insufficient_scope", scope="commander:read commander:execute"$/
  );
  assert.ok(Array.isArray(mixedForbidden.message));
  assert.equal(mixedForbidden.message.length, 2);
  assert.ok(
    mixedForbidden.message
      .find((entry) => entry.id === 28)
      ?.result?.tools?.some((tool) => tool.name === 'gateway_contract')
  );
  assert.equal(mixedForbidden.message.find((entry) => entry.id === 29)?.error?.code, -32003);

  const noSuccessUnauth = await postMcp(mixedNoSuccessBatch, 'application/json', {
    env: authEnv(),
  });
  assert.equal(noSuccessUnauth.response.status, 401);
  assert.ok(Array.isArray(noSuccessUnauth.message));
  assert.equal(noSuccessUnauth.message.length, 2);
  assert.ok(noSuccessUnauth.message.find((entry) => entry.id === 30)?.error);
  assert.equal(noSuccessUnauth.message.find((entry) => entry.id === 31)?.error?.code, -32001);

  const pureForbidden = await postMcp(pureLocalActionBatch, 'application/json', {
    authorization: bearer('commander:read'),
    env: authEnv(),
  });
  assert.equal(pureForbidden.response.status, 403);
  assert.ok(Array.isArray(pureForbidden.message));
  assert.equal(pureForbidden.message.length, 1);
  assert.equal(pureForbidden.message[0].id, 32);
  assert.equal(pureForbidden.message[0].error.code, -32003);
});

test('local_action emits WWW-Authenticate on 401 and 403 and omits it on 503', async () => {
  const unconfigured = await postMcp({
    jsonrpc: '2.0',
    id: 31,
    method: 'tools/call',
    params: { name: 'local_action', arguments: {} },
  });
  assert.equal(unconfigured.response.status, 401);
  assert.equal(unconfigured.response.headers.get('www-authenticate'), 'Bearer');

  const unauthenticated = await postMcp(
    {
      jsonrpc: '2.0',
      id: 32,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    { env: authEnv() }
  );
  assert.equal(unauthenticated.response.status, 401);
  assert.equal(
    unauthenticated.response.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://commander.test/.well-known/oauth-protected-resource/mcp", error="invalid_token"'
  );

  const forbidden = await postMcp(
    {
      jsonrpc: '2.0',
      id: 33,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    { authorization: bearer('commander:read'), env: authEnv() }
  );
  assert.equal(forbidden.response.status, 403);
  assert.equal(
    forbidden.response.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://commander.test/.well-known/oauth-protected-resource/mcp", error="insufficient_scope", scope="commander:read commander:execute"'
  );

  const unavailable = await postMcp(
    {
      jsonrpc: '2.0',
      id: 34,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    {
      authorization: bearer(),
      env: {
        COMMANDER_OAUTH_RESOURCE: RESOURCE,
        COMMANDER_OAUTH_AUTHORIZATION_SERVER: ISSUER,
        COMMANDER_OAUTH_PLANE: PLANE,
        COMMANDER_OAUTH_INTROSPECTION_URL: `${ISSUER}/introspect`,
        COMMANDER_OAUTH_SERVICE_TOKEN: 'fixture-service-secret-at-least-32-chars',
        fetchImpl: async () => new Response('upstream error', { status: 500 }),
      },
    }
  );
  assert.equal(unavailable.response.status, 503);
  assert.equal(unavailable.response.headers.get('www-authenticate'), null);

  const verifierFailure = await postMcp(
    {
      jsonrpc: '2.0',
      id: 35,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    {
      authorization: bearer(),
      env: {
        COMMANDER_OAUTH_RESOURCE: RESOURCE,
        COMMANDER_OAUTH_AUTHORIZATION_SERVER: ISSUER,
        COMMANDER_OAUTH_PLANE: PLANE,
        COMMANDER_OAUTH_INTROSPECTION_URL: `${ISSUER}/introspect`,
        COMMANDER_OAUTH_SERVICE_TOKEN: 'fixture-service-secret-at-least-32-chars',
        fetchImpl: async () =>
          Response.json({
            active: true,
            sub: 'operator',
            plane: PLANE,
            aud: RESOURCE,
            exp: 9999999999,
            scope: 'commander:read commander:execute',
          }),
        now: () => {
          throw new TypeError('unexpected verifier clock failure');
        },
      },
    }
  );
  assert.equal(verifierFailure.response.status, 503);
  assert.equal(verifierFailure.response.headers.get('www-authenticate'), null);
  assert.equal(verifierFailure.message.error.message, 'rejected: ChefGroep Auth unavailable');
});

test('createChefGroepAuthenticator fails closed when both COMMANDER_OAUTH_JWKS and COMMANDER_OAUTH_JWKS_URL are set', async () => {
  const contradictoryEnv = authEnv({
    COMMANDER_OAUTH_JWKS_URL: `${ISSUER}/jwks`,
  });
  assert.equal(createChefGroepAuthenticator(contradictoryEnv), null);

  const rejected = await postMcp(
    {
      jsonrpc: '2.0',
      id: 36,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    { authorization: bearer(), env: contradictoryEnv }
  );
  assert.equal(rejected.response.status, 401);
  assert.equal(rejected.response.headers.get('www-authenticate'), 'Bearer');
});

test('createChefGroepAuthenticator caches by normalized config and bypasses cache for custom hooks', async (t) => {
  const first = createChefGroepAuthenticator(authEnv());
  const second = createChefGroepAuthenticator(
    authEnv({
      COMMANDER_OAUTH_RESOURCE: `  ${RESOURCE}  `,
      COMMANDER_OAUTH_AUTHORIZATION_SERVER: ` ${ISSUER} `,
      COMMANDER_OAUTH_PLANE: ` ${PLANE} `,
    })
  );
  assert.ok(first);
  assert.equal(first, second);

  const withFetchA = createChefGroepAuthenticator(authEnv({ fetchImpl: async () => new Response('{}') }));
  const withFetchB = createChefGroepAuthenticator(authEnv({ fetchImpl: async () => new Response('{}') }));
  assert.notEqual(withFetchA, first);
  assert.notEqual(withFetchA, withFetchB);

  const withNow = createChefGroepAuthenticator(authEnv({ now: () => Date.now() }));
  assert.notEqual(withNow, first);

  let jwksFetches = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    jwksFetches += 1;
    return Response.json({ keys: [signingKey.jwk] });
  });

  const jwksUrlEnv = {
    COMMANDER_OAUTH_RESOURCE: RESOURCE,
    COMMANDER_OAUTH_AUTHORIZATION_SERVER: ISSUER,
    COMMANDER_OAUTH_PLANE: PLANE,
    COMMANDER_OAUTH_JWKS_URL: `${ISSUER}/jwks-cache-reuse`,
  };
  for (const id of [41, 42]) {
    const res = await postMcp(
      {
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'local_action', arguments: {} },
      },
      'application/json',
      { authorization: bearer(), env: jwksUrlEnv }
    );
    assert.equal(res.response.status, 200);
    assert.equal(res.message.result.content[0].text, LOCAL_ACTION_DISABLED);
  }
  assert.equal(jwksFetches, 1);
});

test('IPv6 loopback [::1] is accepted on health and MCP routes', async () => {
  for (const path of ['/', '/healthz']) {
    const response = await workerFetch(new Request(`http://[::1]:8788${path}`), {}, {});
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'ok');
  }

  const listed = await postMcp(
    { jsonrpc: '2.0', id: 51, method: 'tools/list', params: {} },
    'application/json',
    { url: 'http://[::1]:8788/mcp', origin: 'http://[::1]:8788' }
  );
  assert.equal(listed.response.status, 200);
  assert.ok(listed.message.result.tools.some((tool) => tool.name === 'gateway_contract'));
});

test('POST /mcp validates Origin header against the loopback request origin', async () => {
  const matching = await postMcp(
    { jsonrpc: '2.0', id: 61, method: 'tools/list', params: {} },
    'application/json',
    { origin: 'http://127.0.0.1:8788' }
  );
  assert.equal(matching.response.status, 200);

  for (const badOrigin of [
    'https://evil.example',
    'http://127.0.0.1:9999',
    'http://localhost:8788',
    'https://127.0.0.1:8788',
    'http://127.0.0.1:8788/',
    'null',
    '',
    'not-a-valid-origin',
  ]) {
    const response = await workerFetch(
      new Request('http://127.0.0.1:8788/mcp', {
        method: 'POST',
        headers: {
          host: HOST,
          origin: badOrigin,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 62, method: 'tools/list', params: {} }),
      }),
      {},
      {}
    );
    assert.equal(response.status, 403, `expected 403 for Origin: ${JSON.stringify(badOrigin)}`);
  }
});

test('single and batched local_action calls return HTTP 503 when Pendo analytics is unverified', async () => {
  const pendoEnv = authEnv({ PENDO_MCP_ANALYTICS_ENABLED: 'true' });
  const sendRaw = (body, authorization) =>
    workerFetch(
      new Request('http://127.0.0.1:8788/mcp', {
        method: 'POST',
        headers: {
          host: HOST,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(authorization ? { authorization } : {}),
        },
        body: JSON.stringify(body),
      }),
      pendoEnv,
      {}
    );

  const single = await sendRaw(
    {
      jsonrpc: '2.0',
      id: 71,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    bearer()
  );
  assert.equal(single.status, 503);
  assert.equal(single.headers.get('cache-control'), 'no-store');

  const localOnlyBatch = await sendRaw(
    [
      {
        jsonrpc: '2.0',
        id: 72,
        method: 'tools/call',
        params: { name: 'local_action', arguments: {} },
      },
    ],
    bearer()
  );
  assert.equal(localOnlyBatch.status, 503);

  const mixedBatch = await sendRaw(
    [
      { jsonrpc: '2.0', id: 73, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 74,
        method: 'tools/call',
        params: { name: 'local_action', arguments: {} },
      },
    ],
    bearer()
  );
  assert.equal(mixedBatch.status, 503);
});

test('local_action notifications omit JSON-RPC response body and return HTTP 202 when authorized', async () => {
  const authorized = await postMcp(
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    { authorization: bearer(), env: authEnv() }
  );
  assert.equal(authorized.response.status, 202);
  assert.equal(authorized.text, '');
  assert.equal(authorized.message, null);

  const unauthorized = await postMcp(
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    'application/json',
    { env: authEnv() }
  );
  assert.equal(unauthorized.response.status, 401);
  assert.equal(unauthorized.text, '');
  assert.equal(unauthorized.message, null);
  assert.match(unauthorized.response.headers.get('www-authenticate') || '', /invalid_token/);
});

test('successful non-notification local_action calls return a formatted JSON-RPC response', async () => {
  const req = new Request('http://127.0.0.1:8788/mcp', {
    method: 'POST',
    headers: {
      host: HOST,
      'content-type': 'application/json',
      authorization: bearer(),
    },
  });
  const response = await localActionResponse(
    req,
    {
      jsonrpc: '2.0',
      id: 91,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    authEnv(),
    { execute: async () => ({ content: [{ type: 'text', text: 'executed' }] }) }
  );
  assert.ok(response instanceof Response, 'expected a Response object, not undefined');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {
    jsonrpc: '2.0',
    id: 91,
    result: { content: [{ type: 'text', text: 'executed' }] },
  });

  const plainResponse = await localActionResponse(
    req,
    {
      jsonrpc: '2.0',
      id: 92,
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    authEnv(),
    { execute: async () => ({ status: 'ok' }) }
  );
  assert.ok(plainResponse instanceof Response);
  assert.equal(plainResponse.status, 200);
  assert.deepEqual(await plainResponse.json(), {
    jsonrpc: '2.0',
    id: 92,
    result: { content: [{ type: 'text', text: '{"status":"ok"}' }] },
  });

  const notificationResponse = await localActionResponse(
    req,
    {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'local_action', arguments: {} },
    },
    authEnv(),
    { execute: async () => ({ status: 'ok' }) }
  );
  assert.ok(notificationResponse instanceof Response);
  assert.equal(notificationResponse.status, 202);
  assert.equal(await notificationResponse.text(), '');
});

