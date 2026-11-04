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
import { LOCAL_ACTION_DISABLED } from '../../packages/mcp-cloudflare/src/local-action.mjs';
import {
  MCP_MAX_REQUEST_BYTES,
  TOOLS,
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

async function postMcp(body, contentType = 'application/json', { authorization, env = {} } = {}) {
  const headers = {
    host: HOST,
    'content-type': contentType,
    accept: 'application/json, text/event-stream',
  };
  if (authorization) headers.authorization = authorization;
  const response = await workerFetch(
    new Request('http://127.0.0.1:8788/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    env,
    {}
  );
  const text = await response.text();
  return { response, text, message: parseRpc(text, response.headers.get('content-type')) };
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
