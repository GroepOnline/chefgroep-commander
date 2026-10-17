import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SPACE_EXECUTION_CAPABILITIES,
  SPACE_LIFECYCLE_CAPABILITIES,
  SpaceAmbiguousResultError,
  SpaceApiError,
  SpaceConfigError,
  SpaceHttpClient,
  SpaceOperationTimeoutError,
  SpaceRecoveryRequiredError,
  SpaceSandboxProvider,
  TargetFabric,
  TargetPolicyError,
  createSpaceSandboxProvider,
  spaceIdempotencyKey,
  validateSpaceTemplate,
} from '../../packages/targets/src/index.js';

const request = {
  provider: 'space',
  request_id: 'space-req-1',
  owner_principal: 'principal:operator-1',
  profile: 'ci',
  name: 'chef-space-1',
  disposable: true,
  ttl_minutes: 30,
  labels: { purpose: 'test' },
  secret_refs: [],
};

const ACTION_STATE_MAP = {
  pause: 'paused',
  suspend: 'suspended',
  wake: 'running',
  delete: 'deleted',
};

function fakeClient({
  operation = 'succeeded',
  state = 'running',
  autoTransition = true,
  resources = { vcpu: 2, memory_mib: 4096, disk_mib: 8192 },
} = {}) {
  const calls = [];
  let currentState = state;
  let currentMetadata = null;
  let currentCreateKey = null;
  return {
    calls,
    setState(next) {
      currentState = next;
    },
    async create(body, key) {
      calls.push(['create', body, key]);
      if (currentCreateKey !== key) {
        currentCreateKey = key;
        currentMetadata = { ...body.metadata };
      }
      if (autoTransition) currentState = state;
      return { sandbox_id: 'sbx_test1', operation_id: 'op_create1' };
    },
    async get(id) {
      calls.push(['get', id]);
      return {
        sandbox_id: id,
        status: currentState,
        metadata: currentMetadata,
        ...(resources ? { resources } : {}),
      };
    },
    async operation(id) {
      calls.push(['operation', id]);
      return { status: operation };
    },
    async lifecycle(id, action, key) {
      calls.push(['lifecycle', id, action, key]);
      if (autoTransition && ACTION_STATE_MAP[action]) {
        currentState = ACTION_STATE_MAP[action];
      }
      return { operation_id: 'op_lifecycle1' };
    },
    async delete(id, key) {
      calls.push(['delete', id, key]);
      if (autoTransition) currentState = 'deleted';
      return { operation_id: 'op_delete1' };
    },
  };
}

function fabric(client, config = {}) {
  return new TargetFabric({
    providers: [
      new SpaceSandboxProvider({
        client,
        template: 'seed:0.8.0',
        pollMs: 0,
        maxPolls: 3,
        sleep: async () => {},
        ...config,
      }),
    ],
  });
}

test('SPACE prepares disposable Firecracker lifecycle only and separates lifecycle vs execution capabilities', async () => {
  const client = fakeClient();
  const target = await fabric(client).prepare(request);
  assert.equal(target.target_id, 'ephemeral:space:sbx_test1');
  assert.equal(target.state, 'running');
  assert.deepEqual(target.capabilities, [...SPACE_LIFECYCLE_CAPABILITIES]);
  assert.deepEqual(target.lifecycle_capabilities, [...SPACE_LIFECYCLE_CAPABILITIES]);
  assert.deepEqual(target.execution_capabilities, [...SPACE_EXECUTION_CAPABILITIES]);
  assert.equal(target.evidence.lifecycle_ready, true);
  assert.equal(target.evidence.execution_ready, false);
  assert.equal(target.evidence.ttl_enforced, false);
  assert.equal(target.evidence.verified, true);
  assert.equal(target.evidence.owner_principal, 'principal:operator-1');
  assert.equal(client.calls[0][1].runtime, 'fc');
  assert.deepEqual(client.calls[0][1].resources, { vcpu: 2, memory_mib: 4096, disk_mib: 8192 });
  assert.deepEqual(target.resources, { cpu: 2, memory: 4, disk: 8 });
  assert.equal(client.calls[0][1].metadata.commander_request_id, request.request_id);
  assert.equal(client.calls[0][1].metadata.commander_owner, 'principal:operator-1');
  assert.match(client.calls[0][2], /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(target).includes('SPACE_API_TOKEN'), false);
});

test('SPACE idempotent create evidence preserves the sandbox persisted expiry', async () => {
  let clock = Date.parse('2026-10-17T06:00:00.000Z');
  const client = fakeClient();
  const f = fabric(client, { now: () => clock });
  const provider = f.provider('space');
  const first = await provider.prepare(request);
  clock += 5000;
  const replay = await provider.prepare(request);

  const createCalls = client.calls.filter(([method]) => method === 'create');
  assert.equal(createCalls[0][2], createCalls[1][2]);
  assert.deepEqual(createCalls[0][1], createCalls[1][1],
    'SPACE retries must reuse the original method/path/body/idempotency key');
  assert.equal(replay.evidence.expires_at, first.evidence.expires_at);
  await assert.rejects(provider.prepare({ ...request, ttl_minutes: 60 }),
    /create replay changed the original request/);
  assert.equal(client.calls.filter(([method]) => method === 'create').length, 2,
    'changed TTL was rejected before contacting SPACE');
});

test('SPACE rejects implicitly mutable and bare template references', () => {
  assert.equal(validateSpaceTemplate('seed:0.8.0'), 'seed:0.8.0');
  assert.equal(
    validateSpaceTemplate('seed@sha256:' + 'a'.repeat(64)),
    'seed@sha256:' + 'a'.repeat(64)
  );
  assert.equal(
    validateSpaceTemplate('seed:0.8.0@sha256:' + 'b'.repeat(64)),
    'seed:0.8.0@sha256:' + 'b'.repeat(64)
  );
  for (const invalidTemplate of [
    '',
    'seed',
    'ubuntu',
    'latest',
    'seed:latest',
    'seed:LATEST',
    'seed:main',
    'seed:master',
    'seed:head',
    'seed:edge',
    'seed:nightly',
    'seed:dev',
    'seed:canary',
    'seed:stable',
    'seed:current',
    'seed:prod',
    'seed:release',
    'seed:nonversiontag',
    'seed:',
    ':0.8.0',
    'seed@sha256:short',
    'seed@md5:' + 'a'.repeat(64),
    '../seed:0.8.0',
  ]) {
    assert.throws(
      () => validateSpaceTemplate(invalidTemplate),
      SpaceConfigError,
      `expected template "${invalidTemplate}" to be rejected`
    );
  }
});

test('SPACE idempotency keys are deterministic per owner, operation, target and request', async () => {
  const base = {
    owner: 'principal:alice',
    operation: 'pause',
    requestId: 'req-100',
    targetId: 'sbx_test1',
  };
  const key1 = spaceIdempotencyKey(base);
  const key2 = spaceIdempotencyKey({ ...base });
  assert.equal(key1, key2);
  assert.match(key1, /^[a-f0-9]{64}$/);

  const diffOwner = spaceIdempotencyKey({ ...base, owner: 'principal:bob' });
  const diffOp = spaceIdempotencyKey({ ...base, operation: 'suspend' });
  const diffReq = spaceIdempotencyKey({ ...base, requestId: 'req-101' });
  const diffTarget = spaceIdempotencyKey({ ...base, targetId: 'sbx_test2' });
  assert.notEqual(key1, diffOwner);
  assert.notEqual(key1, diffOp);
  assert.notEqual(key1, diffReq);
  assert.notEqual(key1, diffTarget);

  const client = fakeClient();
  const f = fabric(client);
  const target = await f.prepare(request);
  const pause1 = await f.pause(target, { request_id: 'mut-1', owner_principal: 'principal:operator-1' });
  const pause2 = await f.pause(target, { request_id: 'mut-1', owner_principal: 'principal:operator-1' });
  const pauseOtherOwner = await f.pause(target, { request_id: 'mut-1', owner_principal: 'principal:operator-2' });
  assert.equal(pause1.idempotency_key, pause2.idempotency_key);
  assert.notEqual(pause1.idempotency_key, pauseOtherOwner.idempotency_key);
});

test('SPACE refuses unsupported profiles, secrets, bootstrap, workspace and non-disposable targets before API', async () => {
  const client = fakeClient();
  const f = fabric(client);
  for (const patch of [
    { disposable: false },
    { profile: 'browser' },
    { secret_refs: ['broker://secret'] },
    { workspace: { path: 'repo' } },
    { bootstrap: { artifact_ref: 'sha256:dummy' } },
    { labels: { bad: 123 } },
  ]) {
    await assert.rejects(f.prepare({ ...request, ...patch }), /SPACE|metadata|artifact/i);
  }
  assert.equal(client.calls.length, 0);
});

test('SPACE failed operation never claims a created sandbox or deletes an ambiguous target', async () => {
  const client = fakeClient({ operation: 'failed' });
  await assert.rejects(fabric(client).prepare(request), (err) => {
    assert.ok(err instanceof SpaceApiError);
    assert.ok(err instanceof SpaceRecoveryRequiredError);
    assert.equal(err.recoveryRequired, true);
    assert.equal(err.verified, false);
    return true;
  });
  assert.equal(
    client.calls.some(([method]) => method === 'delete'),
    false
  );
});

test('SPACE lifecycle maps suspend, pause and wake, verifies postcondition state, and requires disposable destruction', async () => {
  const client = fakeClient();
  const f = fabric(client);
  const target = await f.prepare(request);
  const paused = await f.provider('space').pause(target);
  assert.equal(paused.verified, true);
  assert.equal(paused.state, 'paused');

  const stopped = await f.provider('space').stop(target);
  assert.equal(stopped.verified, true);
  assert.equal(stopped.state, 'suspended');

  const resumed = await f.provider('space').resume(target);
  assert.equal(resumed.verified, true);
  assert.equal(resumed.state, 'running');

  assert.deepEqual(
    client.calls.filter(([kind]) => kind === 'lifecycle').map((x) => x[2]),
    ['pause', 'suspend', 'wake']
  );
  await assert.rejects(
    f.provider('space').destroy({ ...target, disposable: false }),
    TargetPolicyError
  );
  const destroyed = await f.destroy(target);
  assert.equal(destroyed.verified, true);
  assert.equal(destroyed.state, 'deleted');
  assert.equal(client.calls.filter(([method]) => method === 'delete').length, 1);
  assert.throws(() => f.provider('space').fork(target), TargetPolicyError);
});

test('SPACE lifecycle rejects with SpaceRecoveryRequiredError when postcondition state does not match', async () => {
  const client = fakeClient({ autoTransition: false, state: 'running' });
  const f = fabric(client);
  const target = await f.prepare(request);
  await assert.rejects(
    f.pause(target),
    (err) => {
      assert.ok(err instanceof SpaceRecoveryRequiredError);
      assert.equal(err.verified, false);
      assert.equal(err.recoveryRequired, true);
      assert.equal(err.action, 'pause');
      assert.equal(err.observedState, 'running');
      return true;
    }
  );
});

test('SPACE defines distinct error types for operation timeout and ambiguous mutation results', async () => {
  const pendingClient = fakeClient({ operation: 'running' });
  await assert.rejects(
    fabric(pendingClient, { maxPolls: 2 }).prepare(request),
    (err) => {
      assert.ok(err instanceof SpaceOperationTimeoutError);
      assert.equal(err.timeout, true);
      assert.equal(err.ambiguous, true);
      assert.equal(err.recoveryRequired, true);
      assert.equal(err.verified, false);
      return true;
    }
  );

  const key = spaceIdempotencyKey({
    owner: 'principal:operator-1',
    operation: 'create',
    requestId: 'req-ambig',
    targetId: 'chef-space-1',
  });
  const droppingHttp = new SpaceHttpClient({
    apiUrl: 'https://space.example',
    token: 'not-a-real-token-but-long-enough',
    fetchImpl: async () => {
      throw new Error('socket hang up after write');
    },
  });
  await assert.rejects(
    droppingHttp.create({ name: 'chef-space-1' }, key),
    (err) => {
      assert.ok(err instanceof SpaceAmbiguousResultError);
      assert.equal(err.ambiguous, true);
      assert.equal(err.recoveryRequired, true);
      assert.equal(err.verified, false);
      return true;
    }
  );
});

test('SPACE provider requires explicit approved configuration, template and secure transport', () => {
  const env = {
    COMMANDER_SPACE_TARGETS: '1',
    SPACE_API_URL: 'http://127.0.0.1:8080',
    SPACE_API_TOKEN: 'not-a-real-token-but-long-enough',
    SPACE_TEMPLATE: 'seed:0.8.0',
  };
  const provider = createSpaceSandboxProvider({
    env,
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
  });
  assert.equal(provider.id, 'space');
  for (const mutation of [
    { COMMANDER_SPACE_TARGETS: '0' },
    { SPACE_API_URL: 'https://unapproved.example/api' },
    { SPACE_API_URL: 'http://remote.example' },
    { SPACE_API_URL: 'https://user:password@remote.example' },
    { SPACE_TEMPLATE: 'seed:latest' },
    { SPACE_TEMPLATE: 'seed' },
    { SPACE_TEMPLATE: 'seed:main' },
    { SPACE_API_TOKEN: '' },
  ]) {
    assert.throws(
      () => createSpaceSandboxProvider({ env: { ...env, ...mutation } }),
      SpaceConfigError
    );
  }
});

test('SPACE HTTP transport sends idempotency headers but never follows redirects', async () => {
  const env = {
    COMMANDER_SPACE_TARGETS: '1',
    SPACE_API_URL: 'https://space.example',
    COMMANDER_SPACE_APPROVED_API_HOSTS: 'space.example',
    SPACE_API_TOKEN: 'not-a-real-token-but-long-enough',
    SPACE_TEMPLATE: 'seed:0.8.0',
  };
  const seen = [];
  let createdMetadata;
  const provider = createSpaceSandboxProvider({
    env,
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      if (url.endsWith('/v1/sandboxes')) {
        createdMetadata = JSON.parse(init.body).metadata;
        return { ok: true, json: async () => ({ sandbox_id: 'sbx_one', operation_id: 'op_one' }) };
      }
      if (url.endsWith('/v1/operations/op_one')) {
        return { ok: true, json: async () => ({ status: 'succeeded' }) };
      }
      return {
        ok: true,
        json: async () => ({ sandbox_id: 'sbx_one', status: 'running', metadata: createdMetadata }),
      };
    },
  });
  await new TargetFabric({ providers: [provider] }).prepare(request);
  assert.equal(seen[0].url, 'https://space.example/v1/sandboxes');
  assert.equal(seen[0].init.redirect, 'error');
  assert.match(seen[0].init.headers['Idempotency-Key'], /^[0-9a-f]{64}$/);
});
