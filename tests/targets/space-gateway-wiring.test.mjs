import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSpaceSandboxProvider, SpaceConfigError, TargetFabric,
} from '../../packages/targets/src/index.js';

const BASE_ENV = {
  COMMANDER_SPACE_TARGETS: '1',
  COMMANDER_SPACE_COMMANDS: '1',
  SPACE_API_URL: 'http://127.0.0.1:8080',
  SPACE_DATA_PLANE_URL: 'http://127.0.0.1:8090',
  SPACE_API_TOKEN: 'management-secret-test-token-012345',
  SPACE_TEMPLATE: 'seed:0.8.0',
};

test('SPACE command composition performs owner-verified create + SSE with separate scoped bearer', async () => {
  const observed = [];
  let createBody = null;
  const streamToken = 'scoped-stream-token-only';
  const fakeFetch = async (url, init) => {
    observed.push({ url, method: init.method, auth: init.headers.Authorization, redirect: init.redirect });
    if (url.endsWith('/v1/sandboxes') && init.method === 'POST') {
      createBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ sandbox_id: 'sbx_test1', operation_id: 'op_create1' }));
    }
    if (url.endsWith('/v1/operations/op_create1')) {
      return new Response(JSON.stringify({ status: 'succeeded' }));
    }
    if (url.endsWith('/v1/sandboxes/sbx_test1') && init.method === 'GET') {
      return new Response(JSON.stringify({
        sandbox_id: 'sbx_test1', status: 'running', metadata: createBody.metadata,
        resources: createBody.resources,
      }));
    }
    if (url.endsWith('/v1/sandboxes/sbx_test1/commands')) {
      return new Response(JSON.stringify({
        session_id: 'proc_test01', process_id: 'proc_test01',
        attach: {
          events_url: '/v1/sessions/proc_test01/events', token: streamToken,
          expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
        },
      }));
    }
    if (url.endsWith('/v1/sessions/proc_test01/events')) {
      return new Response([
        'data: {"type":"attached"}', '',
        'data: {"type":"stdout","data_base64":"c3BhY2Utb2s="}', '',
        'data: {"type":"process_exited","exit_code":0}', '', '',
      ].join('\n'), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    throw new Error('unexpected SPACE endpoint');
  };
  const authorizations = [];
  const provider = createSpaceSandboxProvider({
    env: BASE_ENV, fetchImpl: fakeFetch,
    authorizeCommand: async (claim) => {
      authorizations.push(claim);
      return claim.owner_principal === 'principal:operator';
    },
  });
  const fabric = new TargetFabric({ providers: [provider] });
  const target = await fabric.prepare({
    provider: 'space', profile: 'ci', name: 'test-sbx', request_id: 'prepare-01',
    owner_principal: 'principal:operator', disposable: true, ttl_minutes: 30,
  });
  assert.equal(target.evidence.execution_ready, false, 'runtime admission remains off');
  const result = await fabric.executeCommand(target, {
    command: ['sh', '-c', 'printf space-ok'], timeout_ms: 2000,
    request_id: 'run-01', owner_principal: 'principal:operator',
  });
  assert.equal(result.verified, true);
  assert.equal(result.stdout, 'space-ok');
  assert.equal(result.exit_code, 0);
  assert.equal(authorizations.length, 1);
  assert.deepEqual(observed.map((v) => v.url), [
    'http://127.0.0.1:8080/v1/sandboxes',
    'http://127.0.0.1:8080/v1/operations/op_create1',
    'http://127.0.0.1:8080/v1/sandboxes/sbx_test1',
    'http://127.0.0.1:8080/v1/sandboxes/sbx_test1',
    'http://127.0.0.1:8080/v1/sandboxes/sbx_test1/commands',
    'http://127.0.0.1:8090/v1/sessions/proc_test01/events',
  ]);
  assert.equal(observed.at(-1).auth, 'Bearer ' + streamToken);
  assert.ok(observed.slice(0, -1).every((v) => v.auth === 'Bearer ' + BASE_ENV.SPACE_API_TOKEN));
  assert.ok(observed.every((v) => v.redirect === 'error'));
  assert.ok(!JSON.stringify(result).includes(BASE_ENV.SPACE_API_TOKEN) && !JSON.stringify(result).includes(streamToken));
});

test('SPACE executor composition rejects absent policy and unapproved data-plane host', () => {
  const config = {
    ...BASE_ENV, SPACE_API_URL: 'https://mgmt.example',
    COMMANDER_SPACE_APPROVED_API_HOSTS: 'mgmt.example',
    SPACE_DATA_PLANE_URL: 'https://data.example',
  };
  assert.throws(() => createSpaceSandboxProvider({ env: config }), SpaceConfigError);
  assert.throws(() => createSpaceSandboxProvider({
    env: config, authorizeCommand: async () => true,
  }), TypeError);
  assert.doesNotThrow(() => createSpaceSandboxProvider({
    env: { ...config, COMMANDER_SPACE_APPROVED_DATA_HOSTS: 'data.example' },
    authorizeCommand: async () => false,
  }));
  const disabled = createSpaceSandboxProvider({
    env: { ...config, COMMANDER_SPACE_COMMANDS: '0' },
  });
  assert.equal(disabled.commandExecutor, null);
});

test('command admission never blocks a lifecycle-only provider', async () => {
  // A maintenance caller (expiry reconciliation) must be able to build the
  // provider while commands are enabled in the environment. Commands stay
  // impossible: an explicit authorizer is still required to enable them.
  const lifecycle = createSpaceSandboxProvider({ env: BASE_ENV, commandsEnabled: false });
  assert.equal(lifecycle.commandExecutor, null);
  await assert.rejects(
    lifecycle.executeCommand({ provider: 'space' }, { command: ['true'] }),
    /disabled until operator admission/,
  );
  assert.throws(() => createSpaceSandboxProvider({ env: BASE_ENV, commandsEnabled: true }), SpaceConfigError);
  assert.throws(() => createSpaceSandboxProvider({
    env: BASE_ENV, commandsEnabled: 'yes',
  }), TypeError);
});

test('the gateway owner projection is a valid SPACE owner', async () => {
  const capture = [];
  const provider = createSpaceSandboxProvider({
    env: BASE_ENV,
    fetchImpl: async (url, init) => {
      capture.push({ url, body: init.body });
      if (url.endsWith('/v1/sandboxes') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        capture.metadata = body.metadata;
        return new Response(JSON.stringify({ sandbox_id: 'sbx_owner', operation_id: 'op_owner' }));
      }
      if (url.endsWith('/v1/operations/op_owner')) {
        return new Response(JSON.stringify({ status: 'succeeded' }));
      }
      if (url.endsWith('/v1/sandboxes/sbx_owner')) {
        return new Response(JSON.stringify({
          sandbox_id: 'sbx_owner', status: 'running', metadata: capture.metadata,
        }));
      }
      throw new Error('unexpected SPACE endpoint');
    },
    authorizeCommand: async () => true,
  });
  const fabric = new TargetFabric({ providers: [provider] });
  const owner = 'oauth:' + 'a'.repeat(64);
  const target = await fabric.prepare({
    provider: 'space', profile: 'ci', name: 'owned', request_id: 'prepare-owner',
    owner_principal: owner, disposable: true, ttl_minutes: 30,
  });
  assert.equal(target.evidence.owner_principal, owner);
  // The raw OAuth principal id is not a safe owner: it can contain whitespace
  // or exceed the owner bound. The gateway projects it before it reaches here.
  await assert.rejects(fabric.prepare({
    provider: 'space', profile: 'ci', name: 'owned', request_id: 'prepare-raw',
    owner_principal: 'oauth:["internal","alice smith"]', disposable: true, ttl_minutes: 30,
  }), /owner_principal must be a bounded non-empty identifier/);
});
