import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DaytonaSandboxProvider,
  TargetFabric,
  TargetPolicyError,
  TargetProvisionError,
  WorkloadGrantError,
  GitHubRepositoryPolicy,
  validateGitGrant,
} from '../../packages/targets/src/index.js';

const NOW = Date.parse('2026-08-27T12:00:00Z');
const TOKEN = 'github-short-lived-secret';

class GitSandbox {
  constructor({ name = 'repo-box', exists = false, origin = null, branch = 'main' } = {}) {
    this.id = `id-${name}`;
    this.name = name;
    this.state = 'started';
    this.cpu = 2;
    this.memory = 4;
    this.disk = 8;
    this.calls = [];
    this.exists = exists;
    this.origin = origin;
    this.branch = branch;
    this.fs = {
      getFileDetails: async (path) => {
        this.calls.push(['details', path]);
        if (!this.exists) {
          const error = new Error('missing');
          error.status = 404;
          throw error;
        }
        return { path };
      },
    };
    this.git = {
      clone: async (...args) => {
        this.calls.push(['clone', ...args]);
        this.exists = true;
        this.origin = args[0];
        this.branch = args[2] ?? this.branch;
      },
      remoteGet: async (path, name) => {
        this.calls.push(['remoteGet', path, name]);
        // @daytona/sdk@0.207.0 returns the configured URL directly.
        return this.origin;
      },
      status: async (path) => {
        this.calls.push(['status', path]);
        return { currentBranch: this.branch };
      },
    };
  }
  async start() { this.calls.push('start'); this.state = 'started'; }
  async stop() { this.calls.push('stop'); this.state = 'stopped'; }
  async refreshData() { this.calls.push('refresh'); }
  async delete() { this.calls.push('delete'); this.state = 'destroyed'; }
}
class GitClient {
  constructor(box = null) {
    this.box = box;
    this.getCalls = 0;
    this.created = [];
  }
  async get() {
    this.getCalls += 1;
    if (this.box) return this.box;
    const error = new Error('missing');
    error.name = 'DaytonaNotFoundError';
    throw error;
  }
  async create(params) {
    this.created.push(params);
    this.box = new GitSandbox({ name: params.name });
    return this.box;
  }
}

const repositoryPolicy = new GitHubRepositoryPolicy({ allowedOwners: ['ExampleOrg'] });

function targetFabric(client, { grantBroker = null, policy = repositoryPolicy } = {}) {
  return new TargetFabric({
    repositoryPolicy: policy,
    providers: [new DaytonaSandboxProvider({
      client,
      grantBroker,
      now: () => NOW,
      imageFactory: (image) => ({ base: image }),
    })],
  });
}

function request(overrides = {}) {
  return {
    request_id: 'req-git-1',
    provider: 'daytona',
    profile: 'ci',
    name: 'repo-box',
    ttl_minutes: 30,
    labels: {},
    secret_refs: [],
    workspace: {
      path: 'workspace/repo',
      repo_url: 'https://github.com/ExampleOrg/ExampleRepo.git',
      branch: 'main',
      depth: 1,
    },
    ...overrides,
  };
}
test('allowlisted public repository materializes without a workload grant', async () => {
  const client = new GitClient(new GitSandbox());
  const target = await targetFabric(client).prepare(request());
  const clone = client.box.calls.find((call) => Array.isArray(call) && call[0] === 'clone');
  assert.deepEqual(clone.slice(1, 5), [
    'https://github.com/ExampleOrg/ExampleRepo.git',
    'workspace/repo',
    'main',
    undefined,
  ]);
  assert.equal(clone[5], undefined);
  assert.equal(clone[6], undefined);
  assert.equal(target.workspace.action, 'repo-cloned');
  assert.equal(target.workspace.repository, 'https://github.com/ExampleOrg/ExampleRepo.git');
});

test('private clone leases credentials only inside the provider and releases them', async () => {
  const client = new GitClient(new GitSandbox());
  const calls = [];
  const broker = {
    async lease(refs, context) {
      calls.push(['lease', refs, context]);
      return {
        lease_id: 'lease-1',
        expires_at: new Date(NOW + 5 * 60_000).toISOString(),
        git: { username: 'x-access-token', password: TOKEN },
      };
    },
    async release(id) { calls.push(['release', id]); },
  };
  const target = await targetFabric(client, { grantBroker: broker }).prepare(request({
    secret_refs: ['grant://github/read-only'],
  }));
  const clone = client.box.calls.find((call) => Array.isArray(call) && call[0] === 'clone');
  assert.equal(clone[5], 'x-access-token');
  assert.equal(clone[6], TOKEN);
  assert.deepEqual(calls.at(-1), ['release', 'lease-1']);
  assert.equal(JSON.stringify(target).includes(TOKEN), false);
  assert.equal(JSON.stringify(target).includes('grant://github/read-only'), false);
});

test('private clone without a broker fails before sandbox lookup or creation', async () => {
  const client = new GitClient();
  await assert.rejects(
    targetFabric(client).prepare(request({ secret_refs: ['grant://github/read-only'] })),
    WorkloadGrantError,
  );
  assert.equal(client.getCalls, 0);
  assert.equal(client.created.length, 0);
});

test('expired or overlong workload grants fail closed', () => {
  assert.throws(
    () => validateGitGrant({
      lease_id: 'expired',
      expires_at: new Date(NOW - 1).toISOString(),
      git: { username: 'u', password: 'p' },
    }, { now: NOW }),
    WorkloadGrantError,
  );
  assert.throws(
    () => validateGitGrant({
      lease_id: 'too-long',
      expires_at: new Date(NOW + 16 * 60_000).toISOString(),
      git: { username: 'u', password: 'p' },
    }, { now: NOW }),
    WorkloadGrantError,
  );
});
test('repository materialization without an explicit policy fails before provider dispatch', async () => {
  const client = new GitClient();
  await assert.rejects(
    targetFabric(client, { policy: null }).prepare(request()),
    TargetPolicyError,
  );
  assert.equal(client.getCalls, 0);
  assert.equal(client.created.length, 0);
});

test('repository owner outside configured policy is rejected before provider dispatch', async () => {
  const client = new GitClient();
  await assert.rejects(
    targetFabric(client).prepare(request({
      workspace: { path: 'workspace/repo', repo_url: 'https://github.com/OtherOrg/repo.git' },
    })),
    TargetPolicyError,
  );
  assert.equal(client.getCalls, 0);
});

test('existing checkout is reused only when origin and branch match', async () => {
  const box = new GitSandbox({
    exists: true,
    origin: 'https://github.com/ExampleOrg/ExampleRepo.git',
    branch: 'main',
  });
  const target = await targetFabric(new GitClient(box)).prepare(request());
  assert.equal(target.workspace.action, 'repo-reused');
  assert.equal(box.calls.some((call) => Array.isArray(call) && call[0] === 'clone'), false);
  assert.ok(box.calls.some((call) => Array.isArray(call) && call[0] === 'remoteGet'));
  assert.ok(box.calls.some((call) => Array.isArray(call) && call[0] === 'status'));
});

test('existing checkout with an absent Daytona remote fails closed', async () => {
  const box = new GitSandbox({ exists: true, origin: null, branch: 'main' });
  let failure;
  try { await targetFabric(new GitClient(box)).prepare(request()); } catch (error) { failure = error; }
  assert.ok(failure instanceof TargetPolicyError);
  assert.equal(failure.stage, 'workspace');
  assert.equal(failure.cleanup, 'preserved_existing');
  assert.equal(box.calls.some((call) => Array.isArray(call) && call[0] === 'clone'), false);
});

test('existing checkout with wrong origin fails closed', async () => {
  const box = new GitSandbox({
    exists: true,
    origin: 'https://github.com/ExampleOrg/Other.git',
    branch: 'main',
  });
  let failure;
  try { await targetFabric(new GitClient(box)).prepare(request()); } catch (error) { failure = error; }
  assert.ok(failure instanceof TargetPolicyError);
  assert.equal(failure.stage, 'workspace');
  assert.equal(failure.cleanup, 'preserved_existing');
  assert.equal(box.calls.some((call) => Array.isArray(call) && call[0] === 'clone'), false);
});
test('clone failure still releases the short-lived grant and stops a new named box', async () => {
  const client = new GitClient();
  const calls = [];
  const broker = {
    async lease() {
      calls.push('lease');
      return {
        lease_id: 'lease-fail',
        expires_at: new Date(NOW + 5 * 60_000).toISOString(),
        git: { username: 'x-access-token', password: TOKEN },
      };
    },
    async release(id) { calls.push(['release', id]); },
  };
  const originalCreate = client.create.bind(client);
  client.create = async (params) => {
    const box = await originalCreate(params);
    box.git.clone = async () => {
      box.calls.push('clone-fail');
      throw new Error(`clone rejected ${TOKEN}`);
    };
    return box;
  };
  let failure;
  try {
    await targetFabric(client, { grantBroker: broker }).prepare(request({
      secret_refs: ['grant://github/read-only'],
    }));
  } catch (error) { failure = error; }
  assert.ok(failure instanceof TargetProvisionError);
  assert.equal(failure.stage, 'workspace');
  assert.equal(failure.cleanup, 'stopped_preserved_named');
  assert.deepEqual(calls.at(-1), ['release', 'lease-fail']);
  assert.equal(String(failure.message).includes(TOKEN), false);
  assert.equal(client.box.calls.includes('delete'), false);
  assert.ok(client.box.calls.includes('stop'));
});
