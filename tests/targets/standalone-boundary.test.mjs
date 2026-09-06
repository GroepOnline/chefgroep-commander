import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GitHubRepositoryPolicy,
  RepositoryPolicyError,
  SandboxProvider,
  TargetFabric,
} from '../../packages/targets/src/index.js';

class StandaloneProvider extends SandboxProvider {
  constructor() { super('standalone'); }
  async prepare(request) {
    return {
      name: request.name,
      state: 'started',
      capabilities: ['process.exec'],
      provider_ref: { id: 'standalone-1' },
      evidence: { provider: 'standalone' },
    };
  }
}

test('core target fabric executes without ChefGroep services installed', async () => {
  const fabric = new TargetFabric({ providers: [new StandaloneProvider()] });
  const target = await fabric.prepare({
    request_id: 'req-standalone-1',
    provider: 'standalone',
    profile: 'agent-minimal',
    name: 'standalone-1',
    secret_refs: [],
  });
  assert.equal(target.target_id, 'ephemeral:standalone:standalone-1');
  assert.deepEqual(target.capabilities, ['process.exec']);
});

test('repository policy is tenant-configurable and fail-closed', () => {
  const policy = new GitHubRepositoryPolicy({ allowedOwners: ['Acme'] });
  assert.deepEqual(policy.authorize('https://github.com/Acme/project.git'), {
    host: 'github.com',
    owner: 'Acme',
    repository: 'project',
    identity: 'Acme/project',
    url: 'https://github.com/Acme/project.git',
  });
  assert.throws(
    () => policy.authorize('https://github.com/Other/project.git'),
    RepositoryPolicyError,
  );
});
