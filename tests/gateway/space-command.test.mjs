import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { requiredOAuthScopes } from '../../packages/gateway/src/oauth.mjs';

const TOKEN = 'commander-space-gateway-test-token-20261017';
const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://identity.example';
const SERVICE_TOKEN = crypto.randomBytes(32).toString('base64url');

async function rpc(url, sessionId, id, method, params = {}, bearer = null) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (bearer) headers.Authorization = 'Bearer ' + bearer;
  const response = await fetch(url, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return { status: response.status, json: await response.json(), sessionId: response.headers.get('mcp-session-id') };
}

function oauthOptions(respond) {
  return {
    resource: RESOURCE,
    authorizationServer: ISSUER,
    introspectionUrl: `${ISSUER}/v1/introspect`,
    serviceToken: SERVICE_TOKEN,
    plane: 'internal',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(url, `${ISSUER}/v1/introspect`);
      return Response.json(respond(body.token));
    },
  };
}

function active(sub, scope = 'commander:read commander:execute') {
  return {
    active: true,
    sub,
    plane: 'internal',
    scope,
    aud: RESOURCE,
    exp: Math.floor(Date.now() / 1000) + 300,
  };
}

function fakeFabric() {
  const prepares = [];
  const runs = [];
  return {
    prepares, runs,
    async prepare(input) {
      prepares.push(input);
      return {
        target_id: 'ephemeral:space:sbx_own1', provider: 'space', disposable: true,
        provider_ref: { id: 'sbx_own1' },
        evidence: {
          provider: 'space', owner_principal: input.owner_principal,
          expires_at: '2099-01-01T00:00:00.000Z', execution_ready: false,
        },
      };
    },
    async executeCommand(target, input) {
      runs.push({ target, input });
      return { verified: true, exit_code: 0, stdout: 'space-ok', stderr: '', session_id: 'proc_one' };
    },
  };
}

test('target.execute is absent without opt-in and refuses a gateway without authentication', async () => {
  assert.throws(() => createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fakeFabric(), targetExecutionEnabled: true,
  }), /authenticated gateway/);
  // A shared bearer is one identity for every holder, so it can never own a sandbox.
  assert.throws(() => createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fakeFabric(),
    bearerToken: TOKEN, targetExecutionEnabled: true,
  }), /OAuth-authenticated gateway/);
  const gateway = createGateway({ deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fakeFabric() });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {}, null);
    const tools = await rpc(url, init.sessionId, 2, 'tools/list', {}, null);
    assert.ok(!tools.json.result.tools.some((item) => item.name === 'target.execute'));
    const run = await rpc(url, init.sessionId, 3, 'tools/call', { name: 'target.execute', arguments: {} }, null);
    assert.equal(run.json.error.code, -32601);
    const spacePrepare = await rpc(url, init.sessionId, 4, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', request_id: 'untrusted', profile: 'ci', name: 'owned', disposable: true },
    }, null);
    assert.equal(spacePrepare.json.error.code, -32007);
    // The fabric trims provider names; padding must not skip SPACE caller binding.
    const paddedPrepare = await rpc(url, init.sessionId, 5, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: ' space ', request_id: 'untrusted-padded', profile: 'ci', name: 'owned',
        disposable: true, owner_principal: 'oauth:victim' },
    }, null);
    assert.equal(paddedPrepare.json.error.code, -32007);
  } finally { await gateway.close(); }
});

test('a shared gateway bearer cannot own or run a sandbox', async () => {
  const fabric = fakeFabric();
  const audit = [];
  const gateway = createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fabric,
    bearerToken: TOKEN,
    oauth: oauthOptions((token) => active(token)),
    targetExecutionEnabled: true,
    taskSupervisor: { auditStore: { append(event) { audit.push(event); } } },
  });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {}, TOKEN);
    assert.equal(init.status, 200);
    const prepared = await rpc(url, init.sessionId, 2, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-1',
        disposable: true },
    }, TOKEN);
    assert.equal(prepared.json.error.code, -32007);
    assert.equal(prepared.json.error.data.code, 'SPACE_AUTH_REQUIRED');
    const executed = await rpc(url, init.sessionId, 3, 'tools/call', {
      name: 'target.execute',
      arguments: { target: { provider: 'space', evidence: { owner_principal: 'static:gateway-bearer' } },
        command: ['true'], request_id: 'run-1' },
    }, TOKEN);
    assert.equal(executed.json.error.code, -32007);
    assert.equal(executed.json.error.data.code, 'SPACE_AUTH_REQUIRED');
    assert.equal(fabric.prepares.length, 0);
    assert.equal(fabric.runs.length, 0);
    const deniedAudit = audit.filter((event) => event.action === 'target.execute');
    assert.equal(deniedAudit.length, 1);
    assert.equal(deniedAudit[0].status, 'requested', 'denied request cannot claim authorization');
  } finally { await gateway.close(); }
});

test('SPACE target is caller-owned, command invocation is authenticated and not routable to fleet', async () => {
  const fabric = fakeFabric();
  const gateway = createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fabric,
    oauth: oauthOptions((token) => active(token)),
    targetExecutionEnabled: true,
  });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {}, 'alice');
    assert.equal(init.status, 200);
    const listed = await rpc(url, init.sessionId, 2, 'tools/list', {}, 'alice');
    assert.ok(listed.json.result.tools.some((tool) => tool.name === 'target.execute'));
    const wrongOwner = await rpc(url, init.sessionId, 3, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-1',
        owner_principal: 'oauth:another-user' },
    }, 'alice');
    assert.equal(wrongOwner.json.error.code, -32003);
    const paddedOwner = await rpc(url, init.sessionId, 31, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: '\tspace ', name: 'owned', profile: 'ci', request_id: 'prepare-1',
        owner_principal: 'oauth:another-user' },
    }, 'alice');
    assert.equal(paddedOwner.json.error.code, -32003);
    assert.equal(fabric.prepares.length, 0);
    const prepared = await rpc(url, init.sessionId, 4, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-1',
        disposable: true },
    }, 'alice');
    const target = prepared.json.result.structuredContent;
    // The owner is a bounded per-caller projection, never the raw OAuth principal id.
    assert.match(target.evidence.owner_principal, /^oauth:[a-f0-9]{64}$/);
    assert.ok(!target.evidence.owner_principal.includes('alice'));
    assert.equal(fabric.prepares[0].owner_principal, target.evidence.owner_principal);
    const denied = await rpc(url, init.sessionId, 5, 'tools/call', {
      name: 'target.execute',
      arguments: { target: { ...target, evidence: { ...target.evidence,
        owner_principal: 'oauth:another-user' } }, command: ['true'], request_id: 'run-bad' },
    }, 'alice');
    assert.equal(denied.json.error.code, -32003);
    const wrongProvider = await rpc(url, init.sessionId, 6, 'tools/call', {
      name: 'target.execute', arguments: { target: { ...target, provider: 'daytona' },
        command: ['true'], request_id: 'run-bad-provider' },
    }, 'alice');
    assert.equal(wrongProvider.json.error.code, -32003);
    const allowed = await rpc(url, init.sessionId, 7, 'tools/call', {
      name: 'target.execute', arguments: { target, command: ['sh', '-c', 'printf space-ok'],
        timeout_ms: 3000, request_id: 'run-ok' },
    }, 'alice');
    assert.equal(allowed.json.result.structuredContent.stdout, 'space-ok');
    assert.equal(fabric.runs.length, 1);
    assert.equal(fabric.runs[0].input.owner_principal, target.evidence.owner_principal);
    const invalid = await rpc(url, init.sessionId, 8, 'tools/call', {
      name: 'target.execute', arguments: { target, command: ['true'], request_id: 'run-2',
        api_token: 'do-not-forward' },
    }, 'alice');
    assert.equal(invalid.json.error.code, -32003);
    assert.equal(fabric.runs.length, 1);
  } finally { await gateway.close(); }
});

test('two OAuth callers never share sandbox ownership', async () => {
  const fabric = fakeFabric();
  const gateway = createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fabric,
    oauth: oauthOptions((token) => active(token)),
    targetExecutionEnabled: true,
  });
  const { url } = await gateway.listen();
  try {
    const alice = (await rpc(url, null, 1, 'initialize', {}, 'alice')).sessionId;
    const bob = (await rpc(url, null, 2, 'initialize', {}, 'bob')).sessionId;
    const prepared = await rpc(url, alice, 3, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-alice',
        disposable: true },
    }, 'alice');
    const target = prepared.json.result.structuredContent;
    const other = await rpc(url, bob, 4, 'tools/call', {
      name: 'target.execute',
      arguments: { target, command: ['true'], request_id: 'run-bob' },
    }, 'bob');
    assert.equal(other.json.error.code, -32003);
    assert.equal(fabric.runs.length, 0);
    const bobTarget = await rpc(url, bob, 5, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-bob',
        disposable: true },
    }, 'bob');
    assert.notEqual(
      bobTarget.json.result.structuredContent.evidence.owner_principal,
      target.evidence.owner_principal,
    );
  } finally { await gateway.close(); }
});

test('OAuth callers with unusual subjects can still prepare a SPACE target', async () => {
  const fabric = fakeFabric();
  const subjects = {
    'token-with-space': 'alice smith',
    'token-with-long-subject': 'a'.repeat(200),
  };
  const gateway = createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fabric,
    oauth: oauthOptions((token) => active(subjects[token] ?? token)),
    targetExecutionEnabled: true,
  });
  const { url } = await gateway.listen();
  try {
    for (const token of Object.keys(subjects)) {
      const init = await rpc(url, null, 1, 'initialize', {}, token);
      const prepared = await rpc(url, init.sessionId, 2, 'tools/call', {
        name: 'target.prepare',
        arguments: { provider: 'space', name: 'owned', profile: 'ci',
          request_id: 'prepare-' + subjects[token].length, disposable: true },
      }, token);
      assert.equal(prepared.json.error, undefined, token);
      assert.match(prepared.json.result.structuredContent.evidence.owner_principal, /^oauth:[a-f0-9]{64}$/);
    }
  } finally { await gateway.close(); }
});

test('SPACE command tool requires OAuth read and execute scopes', () => {
  assert.deepEqual(requiredOAuthScopes({
    method: 'tools/call', params: { name: 'target.execute', arguments: {} },
  }, [{ name: 'target.execute' }]), ['commander:read', 'commander:execute']);
});

test('nonzero SPACE command exit surfaces its exit code without a success result', async () => {
  const fabric = fakeFabric();
  fabric.executeCommand = async () => {
    throw Object.assign(new Error('SPACE command exited nonzero'),
      { name: 'SpaceCommandError', code: 'SPACE_COMMAND_EXIT', exitCode: 3 });
  };
  const gateway = createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fabric,
    oauth: oauthOptions((token) => active(token)),
    targetExecutionEnabled: true,
  });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {}, 'alice');
    const prepared = await rpc(url, init.sessionId, 2, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-exit', disposable: true },
    }, 'alice');
    const target = prepared.json.result.structuredContent;
    const failed = await rpc(url, init.sessionId, 3, 'tools/call', {
      name: 'target.execute', arguments: { target, command: ['false'], request_id: 'run-exit' },
    }, 'alice');
    assert.equal(failed.json.result, undefined);
    assert.equal(failed.json.error.code, -32002);
    assert.deepEqual(failed.json.error.data, { code: 'SPACE_COMMAND_EXIT', exit_code: 3 });
  } finally { await gateway.close(); }
});
