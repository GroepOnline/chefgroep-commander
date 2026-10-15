import assert from 'node:assert/strict';
import test from 'node:test';
import { TargetFabric, SpaceSandboxProvider, SpaceConfigError, SpaceApiError,
  TargetPolicyError, createSpaceSandboxProvider } from '../../packages/targets/src/index.js';

const request = {
  provider: 'space', request_id: 'space-req-1', profile: 'ci', name: 'chef-space-1',
  disposable: true, ttl_minutes: 30, labels: { purpose: 'test' }, secret_refs: [],
};
function fakeClient({ operation = 'succeeded', state = 'running' } = {}) {
  const calls = [];
  return {
    calls,
    async create(body, key) {
      calls.push(['create', body, key]);
      return { sandbox_id: 'sbx_test1', operation_id: 'op_create1' };
    },
    async get(id) {
      calls.push(['get', id]);
      return { status: state };
    },
    async operation(id) {
      calls.push(['operation', id]);
      return { status: operation };
    },
    async lifecycle(id, action, key) {
      calls.push(['lifecycle', id, action, key]);
      return { operation_id: 'op_lifecycle1' };
    },
    async delete(id, key) {
      calls.push(['delete', id, key]);
      return { operation_id: 'op_delete1' };
    },
  };
}
function fabric(client, config = {}) {
  return new TargetFabric({
    providers: [new SpaceSandboxProvider({
      client, template: 'seed:0.8.0', pollMs: 0, maxPolls: 3,
      sleep: async () => {}, ...config,
    })],
  });
}

test('SPACE prepares disposable Firecracker lifecycle only and does not claim execution readiness', async () => {
  const client = fakeClient();
  const target = await fabric(client).prepare(request);
  assert.equal(target.target_id, 'ephemeral:space:sbx_test1');
  assert.equal(target.state, 'running');
  assert.deepEqual(target.capabilities, ['lifecycle.pause', 'lifecycle.resume']);
  assert.equal(target.evidence.execution_ready, false);
  assert.equal(target.evidence.ttl_enforced, false);
  assert.equal(client.calls[0][1].runtime, 'fc');
  assert.deepEqual(client.calls[0][1].resources, { vcpu: 2, memory_mib: 4096, disk_mib: 8192 });
  assert.equal(client.calls[0][1].metadata.commander_request_id, request.request_id);
  assert.match(client.calls[0][2], /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(target).includes('SPACE_API_TOKEN'), false);
});

test('SPACE refuses unsupported profiles, secrets, bootstrap, workspace and non-disposable targets before API', async () => {
  const client = fakeClient();
  const f = fabric(client);
  for (const patch of [
    { disposable: false }, { profile: 'browser' },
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
  await assert.rejects(fabric(client).prepare(request), SpaceApiError);
  assert.equal(client.calls.some(([method]) => method === 'delete'), false);
});

test('SPACE lifecycle maps suspend, pause and wake and requires disposable destruction', async () => {
  const client = fakeClient();
  const f = fabric(client);
  const target = await f.prepare(request);
  await f.provider('space').pause(target);
  await f.provider('space').stop(target);
  await f.provider('space').resume(target);
  assert.deepEqual(client.calls.filter(([kind]) => kind === 'lifecycle').map((x) => x[2]),
    ['pause', 'suspend', 'wake']);
  await assert.rejects(f.provider('space').destroy({ ...target, disposable: false }), TargetPolicyError);
  await f.destroy(target);
  assert.equal(client.calls.filter(([method]) => method === 'delete').length, 1);
  assert.throws(() => f.provider('space').fork(target), TargetPolicyError);
});

test('SPACE provider requires explicit approved configuration, template and secure transport', () => {
  const env = {
    COMMANDER_SPACE_TARGETS: '1', SPACE_API_URL: 'http://127.0.0.1:8080',
    SPACE_API_TOKEN: 'not-a-real-token-but-long-enough', SPACE_TEMPLATE: 'seed:0.8.0',
  };
  const provider = createSpaceSandboxProvider({ env, fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
  assert.equal(provider.id, 'space');
  for (const mutation of [
    { COMMANDER_SPACE_TARGETS: '0' },
    { SPACE_API_URL: 'https://unapproved.example/api' },
    { SPACE_API_URL: 'http://remote.example' },
    { SPACE_API_URL: 'https://user:password@remote.example' },
    { SPACE_TEMPLATE: 'seed:latest' },
    { SPACE_API_TOKEN: '' },
  ]) {
    assert.throws(() => createSpaceSandboxProvider({ env: { ...env, ...mutation } }), SpaceConfigError);
  }
});

test('SPACE HTTP transport sends idempotency headers but never follows redirects', async () => {
  const env = {
    COMMANDER_SPACE_TARGETS: '1', SPACE_API_URL: 'https://space.example',
    COMMANDER_SPACE_APPROVED_API_HOSTS: 'space.example',
    SPACE_API_TOKEN: 'not-a-real-token-but-long-enough', SPACE_TEMPLATE: 'seed:0.8.0',
  };
  const seen = [];
  const provider = createSpaceSandboxProvider({
    env,
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      if (url.endsWith('/v1/sandboxes')) return { ok: true, json: async () => ({ sandbox_id: 'sbx_one', operation_id: 'op_one' }) };
      if (url.endsWith('/v1/operations/op_one')) return { ok: true, json: async () => ({ status: 'succeeded' }) };
      return { ok: true, json: async () => ({ status: 'running' }) };
    },
  });
  await new TargetFabric({ providers: [provider] }).prepare(request);
  assert.equal(seen[0].url, 'https://space.example/v1/sandboxes');
  assert.equal(seen[0].init.redirect, 'error');
  assert.match(seen[0].init.headers['Idempotency-Key'], /^[0-9a-f]{64}$/);
});
