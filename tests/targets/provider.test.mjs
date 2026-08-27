import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DaytonaSandboxProvider,
  TargetFabric,
  TargetPolicyError,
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
  secret_refs: ['grant://github/read-only'],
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

test('raw provider credentials are rejected before provider dispatch', async () => {
  const client = new FakeDaytona();
  await assert.rejects(
    fabric(client).prepare({ ...request, api_key: `dtn_${'a'.repeat(64)}` }),
    TargetPolicyError,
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

test('explicit disposable targets can be destroyed through provider contract', async () => {
  const box = new FakeSandbox({ id: 'disposable', name: 'temp-box', state: 'started' });
  const f = fabric(new FakeDaytona([box]));
  const target = await f.prepare({ ...request, name: 'temp-box', disposable: true });
  assert.deepEqual(box.calls.find((call) => Array.isArray(call) && call[0] === 'ttl'), ['ttl', 30]);
  const result = await f.destroy(target);
  assert.equal(result.state, 'destroyed');
  assert.ok(box.calls.includes('delete'));
});
