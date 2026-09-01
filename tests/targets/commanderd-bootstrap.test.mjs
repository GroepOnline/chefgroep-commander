import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  DaytonaSandboxProvider,
  TargetFabric,
  TargetPolicyError,
  TargetProvisionError,
} from '../../packages/targets/src/index.js';

const SOURCE_SHA = 'a'.repeat(40);
const BIN = Buffer.from('immutable-commanderd-fixture-v1');
const DIGEST = createHash('sha256').update(BIN).digest('hex');
const ARTIFACT_REF = `commanderd:${SOURCE_SHA}:sha256:${DIGEST}`;

function missing() {
  const error = new Error('missing');
  error.status = 404;
  return error;
}

class BootstrapSandbox {
  constructor({ name = 'bootstrap-box', corruptUpload = false } = {}) {
    this.id = `id-${name}`;
    this.name = name;
    this.state = 'started';
    this.cpu = 2;
    this.memory = 4;
    this.disk = 8;
    this.calls = [];
    this.files = new Map();
    this.dirs = new Set();
    this.corruptUpload = corruptUpload;
    this.fs = {
      getFileDetails: async (remotePath) => {
        this.calls.push(['details', remotePath]);
        if (!this.dirs.has(remotePath) && !this.files.has(remotePath)) throw missing();
        return { path: remotePath };
      },
      createFolder: async (remotePath, mode) => {
        this.calls.push(['mkdir', remotePath, mode]);
        this.dirs.add(remotePath);
      },
      uploadFile: async (bytes, remotePath) => {
        this.calls.push(['upload', remotePath, Buffer.byteLength(bytes)]);
        this.files.set(remotePath, this.corruptUpload ? Buffer.from('corrupt') : Buffer.from(bytes));
      },
      downloadFile: async (remotePath) => {
        this.calls.push(['download', remotePath]);
        if (!this.files.has(remotePath)) throw missing();
        return Buffer.from(this.files.get(remotePath));
      },
      setFilePermissions: async (remotePath, permissions) => {
        this.calls.push(['chmod', remotePath, permissions]);
      },
    };
  }
  async start() { this.calls.push('start'); this.state = 'started'; }
  async stop() { this.calls.push('stop'); this.state = 'stopped'; }
  async delete() { this.calls.push('delete'); this.state = 'destroyed'; }
  async refreshData() { this.calls.push('refresh'); }
}

class BootstrapClient {
  constructor(box = null, options = {}) {
    this.box = box;
    this.options = options;
    this.getCalls = 0;
    this.created = [];
  }
  async get() {
    this.getCalls += 1;
    if (this.box) return this.box;
    const error = missing();
    error.name = 'DaytonaNotFoundError';
    throw error;
  }
  async create(params) {
    this.created.push(params);
    this.box = new BootstrapSandbox({ name: params.name, ...this.options });
    return this.box;
  }
}

function resolver(overrides = {}) {
  return {
    calls: [],
    async resolve(ref, context) {
      this.calls.push([ref, context]);
      return {
        bytes: BIN,
        source_sha: SOURCE_SHA,
        sha256: DIGEST,
        version: '1.0.0-test.1',
        provenance_verified: true,
        ...overrides,
      };
    },
  };
}

function fabric(client, artifactResolver = null) {
  return new TargetFabric({ providers: [new DaytonaSandboxProvider({
    client,
    artifactResolver,
    imageFactory: (image) => ({ base: image }),
  })] });
}

function request(overrides = {}) {
  return {
    request_id: 'req-bootstrap-1',
    provider: 'daytona',
    profile: 'ci',
    name: 'bootstrap-box',
    ttl_minutes: 30,
    labels: {},
    secret_refs: [],
    bootstrap: { artifact_ref: ARTIFACT_REF },
    ...overrides,
  };
}
test('commanderd artifact resolver runs before any Daytona lookup', async () => {
  const client = new BootstrapClient();
  let failure;
  try { await fabric(client).prepare(request()); } catch (error) { failure = error; }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'artifact');
  assert.equal(failure.cleanup, 'none');
  assert.equal(client.getCalls, 0);
  assert.equal(client.created.length, 0);
});

test('artifact digest mismatch fails before sandbox lookup or creation', async () => {
  const client = new BootstrapClient();
  const bad = resolver({ bytes: Buffer.from('tampered') });
  let failure;
  try { await fabric(client, bad).prepare(request()); } catch (error) { failure = error; }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'artifact');
  assert.equal(client.getCalls, 0);
  assert.equal(client.created.length, 0);
});

test('bootstrap request rejects paths URLs and mutable metadata', async () => {
  const client = new BootstrapClient();
  await assert.rejects(
    fabric(client, resolver()).prepare(request({
      bootstrap: { artifact_ref: ARTIFACT_REF, url: 'https://example.com/commanderd' },
    })),
    TargetPolicyError,
  );
  assert.equal(client.getCalls, 0);
});
test('verified commanderd artifact uploads to fixed path with executable mode', async () => {
  const box = new BootstrapSandbox();
  const source = resolver();
  const target = await fabric(new BootstrapClient(box), source).prepare(request());
  assert.equal(source.calls.length, 1);
  assert.equal(source.calls[0][0], ARTIFACT_REF);
  assert.deepEqual(box.calls.find((call) => call[0] === 'mkdir'), ['mkdir', '.chef/bin', '755']);
  assert.deepEqual(box.calls.find((call) => call[0] === 'upload'), [
    'upload', '.chef/bin/commanderd', BIN.length,
  ]);
  assert.deepEqual(box.calls.find((call) => call[0] === 'chmod'), [
    'chmod', '.chef/bin/commanderd', { mode: '755' },
  ]);
  assert.deepEqual(target.bootstrap, {
    kind: 'commanderd', version: '1.0.0-test.1', source_sha: SOURCE_SHA, sha256: DIGEST,
    provenance_verified: true, bytes: BIN.length, remote_path: '.chef/bin/commanderd', verified: true, action: 'uploaded',
  });
  const serialized = JSON.stringify(target);
  assert.equal(serialized.includes(BIN.toString()), false);
  assert.equal(serialized.includes('local_path'), false);
});

test('matching commanderd already in sandbox is reused without upload', async () => {
  const box = new BootstrapSandbox();
  box.dirs.add('.chef/bin');
  box.files.set('.chef/bin/commanderd', Buffer.from(BIN));
  const target = await fabric(new BootstrapClient(box), resolver()).prepare(request());
  assert.equal(target.bootstrap.action, 'reused');
  assert.equal(box.calls.some((call) => call[0] === 'upload'), false);
  assert.ok(box.calls.some((call) => call[0] === 'chmod'));
});
test('remote digest failure stops and preserves a newly-created named sandbox', async () => {
  const client = new BootstrapClient(null, { corruptUpload: true });
  let failure;
  try { await fabric(client, resolver()).prepare(request()); } catch (error) { failure = error; }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'bootstrap');
  assert.equal(failure.cleanup, 'stopped_preserved_named');
  assert.ok(client.box.calls.includes('stop'));
  assert.equal(client.box.calls.includes('delete'), false);
});
test('missing semver or verified provenance fails before Daytona lookup', async () => {
  for (const bad of [
    resolver({ version: '', provenance_verified: true }),
    resolver({ version: '1.0.0', provenance_verified: false }),
  ]) {
    const client = new BootstrapClient();
    let failure;
    try { await fabric(client, bad).prepare(request()); } catch (error) { failure = error; }
    assert.ok(failure instanceof TargetProvisionError);
    assert.equal(failure.stage, 'artifact');
    assert.equal(failure.cleanup, 'none');
    assert.equal(client.getCalls, 0);
  }
});
