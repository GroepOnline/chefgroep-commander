import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { requiredOAuthScopes } from '../../packages/gateway/src/oauth.mjs';

const TOKEN = 'commander-space-gateway-test-token-20261017';
async function rpc(url, sessionId, id, method, params = {}, authenticate = true) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (authenticate) headers.Authorization = 'Bearer ' + TOKEN;
  const response = await fetch(url, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  return { status: response.status, json: await response.json(), sessionId: response.headers.get('mcp-session-id') };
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
  const gateway = createGateway({ deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fakeFabric() });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize', {}, false);
    const tools = await rpc(url, init.sessionId, 2, 'tools/list', {}, false);
    assert.ok(!tools.json.result.tools.some((item) => item.name === 'target.execute'));
    const run = await rpc(url, init.sessionId, 3, 'tools/call', { name: 'target.execute', arguments: {} }, false);
    assert.equal(run.json.error.code, -32601);
    const spacePrepare = await rpc(url, init.sessionId, 4, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', request_id: 'untrusted', profile: 'ci', name: 'owned', disposable: true },
    }, false);
    assert.equal(spacePrepare.json.error.code, -32007);
    // The fabric trims provider names; padding must not skip SPACE caller binding.
    const paddedPrepare = await rpc(url, init.sessionId, 5, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: ' space ', request_id: 'untrusted-padded', profile: 'ci', name: 'owned',
        disposable: true, owner_principal: 'oauth:victim' },
    }, false);
    assert.equal(paddedPrepare.json.error.code, -32007);
  } finally { await gateway.close(); }
});

test('SPACE target is caller-owned, command invocation is authenticated and not routable to fleet', async () => {
  const fabric = fakeFabric();
  const gateway = createGateway({
    deviceId: 'space-test', cwd: os.tmpdir(), targetFabric: fabric,
    bearerToken: TOKEN, targetExecutionEnabled: true,
  });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize');
    assert.equal(init.status, 200);
    const listed = await rpc(url, init.sessionId, 2, 'tools/list');
    assert.ok(listed.json.result.tools.some((tool) => tool.name === 'target.execute'));
    const wrongOwner = await rpc(url, init.sessionId, 3, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-1',
        owner_principal: 'oauth:another-user' },
    });
    assert.equal(wrongOwner.json.error.code, -32003);
    const paddedOwner = await rpc(url, init.sessionId, 31, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: '\tspace ', name: 'owned', profile: 'ci', request_id: 'prepare-1',
        owner_principal: 'oauth:another-user' },
    });
    assert.equal(paddedOwner.json.error.code, -32003);
    assert.equal(fabric.prepares.length, 0);
    const prepared = await rpc(url, init.sessionId, 4, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-1',
        disposable: true },
    });
    const target = prepared.json.result.structuredContent;
    assert.equal(target.evidence.owner_principal, 'static:gateway-bearer');
    assert.equal(fabric.prepares[0].owner_principal, 'static:gateway-bearer');
    const denied = await rpc(url, init.sessionId, 5, 'tools/call', {
      name: 'target.execute',
      arguments: { target: { ...target, evidence: { ...target.evidence,
        owner_principal: 'oauth:another-user' } }, command: ['true'], request_id: 'run-bad' },
    });
    assert.equal(denied.json.error.code, -32003);
    const wrongProvider = await rpc(url, init.sessionId, 6, 'tools/call', {
      name: 'target.execute', arguments: { target: { ...target, provider: 'daytona' },
        command: ['true'], request_id: 'run-bad-provider' },
    });
    assert.equal(wrongProvider.json.error.code, -32003);
    const allowed = await rpc(url, init.sessionId, 7, 'tools/call', {
      name: 'target.execute', arguments: { target, command: ['sh', '-c', 'printf space-ok'],
        timeout_ms: 3000, request_id: 'run-ok' },
    });
    assert.equal(allowed.json.result.structuredContent.stdout, 'space-ok');
    assert.equal(fabric.runs.length, 1);
    assert.equal(fabric.runs[0].input.owner_principal, 'static:gateway-bearer');
    const invalid = await rpc(url, init.sessionId, 8, 'tools/call', {
      name: 'target.execute', arguments: { target, command: ['true'], request_id: 'run-2',
        api_token: 'do-not-forward' },
    });
    assert.equal(invalid.json.error.code, -32003);
    assert.equal(fabric.runs.length, 1);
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
    bearerToken: TOKEN, targetExecutionEnabled: true,
  });
  const { url } = await gateway.listen();
  try {
    const init = await rpc(url, null, 1, 'initialize');
    const prepared = await rpc(url, init.sessionId, 2, 'tools/call', {
      name: 'target.prepare',
      arguments: { provider: 'space', name: 'owned', profile: 'ci', request_id: 'prepare-exit', disposable: true },
    });
    const target = prepared.json.result.structuredContent;
    const failed = await rpc(url, init.sessionId, 3, 'tools/call', {
      name: 'target.execute', arguments: { target, command: ['false'], request_id: 'run-exit' },
    });
    assert.equal(failed.json.result, undefined);
    assert.equal(failed.json.error.code, -32002);
    assert.deepEqual(failed.json.error.data, { code: 'SPACE_COMMAND_EXIT', exit_code: 3 });
  } finally { await gateway.close(); }
});
