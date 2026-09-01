import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DaytonaSandboxProvider,
  TargetFabric,
  TargetPolicyError,
  TargetProvisionError,
} from '../../packages/targets/src/index.js';

class FakeSandbox {
  constructor({ id, name, state = 'stopped', cpu = 1, memory = 1, disk = 3 }) {
    Object.assign(this, { id, name, state, cpu, memory, disk });
    this.calls = [];
  }
  async start() { this.calls.push('start'); this.state = 'started'; }
  async stop() { this.calls.push('stop'); this.state = 'stopped'; }
  async pause() { this.calls.push('pause'); this.state = 'paused'; }
  async setTtl(minutes) { this.calls.push(['ttl', minutes]); }
  async refreshData() { this.calls.push('refresh'); }
  async delete() { this.calls.push('delete'); this.state = 'destroyed'; }
  async createSnapshot(name) { this.calls.push(['snapshot', name]); }
  async fork({ name }) { return new FakeSandbox({ id: `${this.id}-fork`, name, state: 'started' }); }
}

class FakeDaytona {
  constructor(existing = []) {
    this.boxes = new Map(existing.map((box) => [box.name, box]));
    this.created = [];
  }
  async get(idOrName) {
    const box = [...this.boxes.values()].find((candidate) => candidate.id === idOrName || candidate.name === idOrName);
    if (!box) {
      const error = new Error('missing');
      error.name = 'DaytonaNotFoundError';
      throw error;
    }
    return box;
  }
  async create(params) {
    this.created.push(params);
    const box = new FakeSandbox({
      id: `box-${this.created.length}`,
      name: params.name,
      state: 'started',
      cpu: params.resources?.cpu,
      memory: params.resources?.memory,
      disk: params.resources?.disk,
    });
    this.boxes.set(box.name, box);
    return box;
  }
}

function fabric(client) {
  return new TargetFabric({
    providers: [new DaytonaSandboxProvider({ client, imageFactory: (image) => ({ base: image }) })],
  });
}

const request = {
  request_id: 'req-1',
  provider: 'daytona',
  profile: 'ci',
  name: 'ci-req-1',
  ttl_minutes: 30,
  labels: { repo: 'GroepOnline/example' },
  secret_refs: [],
};

test('target.prepare creates Daytona CI profile without caller-side Daytona credentials', async () => {
  const client = new FakeDaytona();
  const target = await fabric(client).prepare(request);
  assert.equal(target.lifecycle, 'ephemeral');
  assert.equal(target.provider, 'daytona');
  assert.equal(target.profile, 'ci');
  assert.equal(target.state, 'started');
  assert.deepEqual(target.resources, { cpu: 2, memory: 4, disk: 8 });
  assert.match(target.target_id, /^ephemeral:daytona:box-/);
  assert.equal(client.created[0].autoDeleteInterval, -1);
  assert.deepEqual(client.created[0].resources, { cpu: 2, memory: 4, disk: 8 });
  assert.deepEqual(client.created[0].image, { base: 'ubuntu:24.04' });
  assert.equal(client.created[0].language, 'python');
  assert.equal(target.evidence.profile_match, true);
  assert.equal(JSON.stringify(client.created[0]).includes('grant://github/read-only'), false);
});

test('target.prepare reuses and starts a named stopped Daytona sandbox', async () => {
  const box = new FakeSandbox({ id: 'existing', name: 'ci-req-1', state: 'stopped' });
  const client = new FakeDaytona([box]);
  const target = await fabric(client).prepare(request);
  assert.equal(client.created.length, 0);
  assert.equal(target.provider_ref.id, 'existing');
  assert.equal(target.state, 'started');
  assert.ok(box.calls.includes('start'));
  assert.deepEqual(target.resources, { cpu: 1, memory: 1, disk: 3 });
  assert.deepEqual(target.desired_resources, { cpu: 2, memory: 4, disk: 8 });
  assert.equal(target.evidence.profile_match, false);
  assert.equal(box.calls.some((call) => Array.isArray(call) && call[0] === 'ttl'), false);
});

test('re-preparing an existing named sandbox as disposable fails closed', async () => {
  const box = new FakeSandbox({ id: 'existing-named', name: 'ci-req-1', state: 'stopped' });
  const client = new FakeDaytona([box]);
  let failure;
  try {
    await fabric(client).prepare({ ...request, disposable: true });
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'lookup');
  assert.equal(failure.cleanup, 'preserved_existing');
  assert.equal(box.calls.includes('start'), false);
  assert.equal(box.calls.some((call) => Array.isArray(call) && call[0] === 'ttl'), false);
  assert.equal(box.calls.includes('delete'), false);
});

test('missing observed Daytona resources never masquerade as a profile match', async () => {
  const box = new FakeSandbox({ id: 'unknown-resources', name: 'ci-req-1', state: 'started' });
  delete box.cpu; delete box.memory; delete box.disk;
  const target = await fabric(new FakeDaytona([box])).prepare(request);
  assert.deepEqual(target.resources, { cpu: null, memory: null, disk: null });
  assert.deepEqual(target.desired_resources, { cpu: 2, memory: 4, disk: 8 });
  assert.equal(target.evidence.profile_match, false);
});

test('raw provider credentials are rejected before provider dispatch', async () => {
  const client = new FakeDaytona();
  await assert.rejects(
    fabric(client).prepare({ ...request, api_key: `dtn_${'a'.repeat(64)}` }),
    TargetPolicyError,
  TargetProvisionError,
  );
  assert.equal(client.created.length, 0);
});

test('destroy is fail-closed for non-disposable named targets', async () => {
  const box = new FakeSandbox({ id: 'existing', name: 'ci-req-1', state: 'started' });
  const f = fabric(new FakeDaytona([box]));
  const target = await f.prepare(request);
  await assert.rejects(f.destroy(target), /disposable target/);
  assert.equal(box.calls.includes('delete'), false);
});

test('direct Daytona provider destroy also fails closed for named targets', async () => {
  const box = new FakeSandbox({ id: 'direct-named', name: 'direct-named', state: 'started' });
  const provider = new DaytonaSandboxProvider({
    client: new FakeDaytona([box]),
    imageFactory: (image) => ({ base: image }),
  });
  await assert.rejects(
    provider.destroy({ provider_ref: { id: 'direct-named' }, disposable: false }),
    TargetPolicyError,
  );
  assert.equal(box.calls.includes('delete'), false);
});

test('explicit disposable targets can be destroyed through provider contract', async () => {
  const client = new FakeDaytona();
  const f = fabric(client);
  const target = await f.prepare({ ...request, name: 'temp-box', disposable: true });
  const box = client.boxes.get('temp-box');
  assert.deepEqual(box.calls.find((call) => Array.isArray(call) && call[0] === 'ttl'), ['ttl', 30]);
  const result = await f.destroy(target);
  assert.equal(result.state, 'destroyed');
  assert.ok(box.calls.includes('delete'));
});

test('partial provisioning deletes a newly-created disposable target on TTL failure', async () => {
  const client = new FakeDaytona();
  const originalCreate = client.create.bind(client);
  client.create = async (params) => {
    const box = await originalCreate(params);
    box.setTtl = async () => {
      box.calls.push('ttl-fail');
      throw new Error('ttl failed');
    };
    return box;
  };

  let failure;
  try {
    await fabric(client).prepare({ ...request, name: 'temp-partial', disposable: true });
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'ttl');
  assert.equal(failure.cleanup, 'deleted_disposable');
  const box = client.boxes.get('temp-partial');
  assert.ok(box.calls.includes('delete'));
  assert.equal(box.state, 'destroyed');
});

test('partial start failure never deletes a named existing target', async () => {
  const box = new FakeSandbox({ id: 'existing-partial', name: 'ci-req-1', state: 'stopped' });
  box.start = async () => {
    box.calls.push('start-fail-after-state-change');
    box.state = 'started';
    throw new Error('start failed');
  };
  const client = new FakeDaytona([box]);

  let failure;
  try {
    await fabric(client).prepare(request);
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'start');
  assert.equal(failure.cleanup, 'restored_existing_stopped');
  assert.equal(box.calls.includes('delete'), false);
  assert.ok(box.calls.includes('stop'));
  assert.equal(box.state, 'stopped');
});

test('workspace preparation uses Daytona fs without shell execution', async () => {
  const box = new FakeSandbox({ id: 'workspace-box', name: 'ci-req-1', state: 'started', cpu: 2, memory: 4, disk: 8 });
  const fsCalls = [];
  box.fs = {
    async getFileDetails(path) {
      fsCalls.push(['details', path]);
      const error = new Error('missing');
      error.status = 404;
      throw error;
    },
    async createFolder(path, mode) {
      fsCalls.push(['mkdir', path, mode]);
    },
  };
  const target = await fabric(new FakeDaytona([box])).prepare({
    ...request,
    workspace: { path: 'workspace/repo', mode: '750' },
  });
  assert.deepEqual(target.workspace, {
    path: 'workspace/repo',
    mode: '750',
    prepared: true,
    action: 'created',
    repository: null,
    branch: null,
  });
  assert.deepEqual(fsCalls, [
    ['details', 'workspace/repo'],
    ['mkdir', 'workspace/repo', '750'],
  ]);
});

test('workspace path traversal is rejected before provider dispatch', async () => {
  const client = new FakeDaytona();
  await assert.rejects(
    fabric(client).prepare({ ...request, workspace: { path: '../outside' } }),
    TargetPolicyError,
  );
  assert.equal(client.created.length, 0);
});
test('workspace failure stops but preserves a newly-created named target', async () => {
  const client = new FakeDaytona();
  let failure;
  try {
    await fabric(client).prepare({ ...request, workspace: { path: 'workspace/repo' } });
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'workspace');
  assert.equal(failure.cleanup, 'stopped_preserved_named');
  const box = client.boxes.get('ci-req-1');
  assert.equal(box.calls.includes('delete'), false);
  assert.ok(box.calls.includes('stop'));
  assert.equal(box.state, 'stopped');
});
