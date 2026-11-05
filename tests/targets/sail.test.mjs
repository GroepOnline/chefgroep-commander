import assert from 'node:assert/strict';
import test from 'node:test';
import { SailSandboxProvider, createSailTargetFabric, TargetFabric } from '../../packages/targets/src/index.js';

const request = {
  request_id: 'sail-req-1', provider: 'sail', profile: 'ci',
  name: 'sail-ci-1', ttl_minutes: 15, disposable: true,
  secret_refs: [],
};

function fakeSdk() {
  const calls = [];
  const boxes = new Map();
  return {
    calls,
    Client: { fromConfig: ({ apiKey }) => ({ keyPresent: Boolean(apiKey) }) },
    Sailbox: {
      async get(id) {
        calls.push(['get', id]);
        const box = [...boxes.values()].find((b) => b.info.sailboxId === id || b.name === id);
        if (!box) throw Object.assign(new Error('missing'), { code: 'NotFound' });
        return box;
      },
      async create({ app, name, client }) {
        calls.push(['create', app, name, client.keyPresent]);
        const box = {
          name, info: { sailboxId: 'sb-test-1', status: 'running' },
          async pause() { calls.push(['pause']); },
          async resume() { calls.push(['resume']); },
          async terminate() { calls.push(['terminate']); },
          async exec(argv) {
            calls.push(['exec', argv]);
            return {
              stdout: (async function* () { yield 'hello'; })(),
              stderr: (async function* () { yield ''; })(),
              async wait() { return { exitCode: 0 }; },
            };
          },
        };
        boxes.set(name, box);
        return box;
      },
    },
  };
}

test('Sail provider is opt-in and rejects missing service credentials before importing SDK', async () => {
  let imported = false;
  await assert.rejects(createSailTargetFabric({
    env: { COMMANDER_SAIL_TARGETS: '0' },
    loadSdk: async () => { imported = true; },
  }), /COMMANDER_SAIL_TARGETS=1/);
  await assert.rejects(createSailTargetFabric({
    env: { COMMANDER_SAIL_TARGETS: '1', COMMANDER_SAIL_APP: 'chef' },
    loadSdk: async () => { imported = true; },
  }), /SAIL_API_KEY/);
  assert.equal(imported, false);
});

test('Sail prepare and lifecycle preserve the canonical target contract', async () => {
  const sdk = fakeSdk();
  const fabric = new TargetFabric({ providers: [new SailSandboxProvider({
    sdk, app: 'chef', apiKey: 'test-service-key',
  })] });
  const target = await fabric.prepare(request);
  assert.equal(target.target_id, 'ephemeral:sail:sb-test-1');
  assert.equal(target.provider, 'sail');
  assert.deepEqual(sdk.calls.find((call) => call[0] === 'create'), ['create', 'chef', 'sail-ci-1', true]);
  assert.equal((await fabric.status(target)).state, 'running');
  assert.equal((await fabric.executeCommand(target, { command: ['echo', 'hello'] })).stdout, 'hello');
  assert.equal((await fabric.pause(target)).state, 'paused');
  assert.equal((await fabric.resume(target)).state, 'started');
  await assert.rejects(fabric.prepare(request), /already exists/);
  assert.equal((await fabric.destroy(target)).state, 'destroyed');
});

test('Sail rejects unsafe or unsupported provisioning before any creation', async () => {
  const sdk = fakeSdk();
  const fabric = new TargetFabric({ providers: [new SailSandboxProvider({
    sdk, app: 'chef', apiKey: 'test-service-key',
  })] });
  for (const unsafe of [
    { disposable: false },
    { profile: 'browser' },
    { workspace: { path: 'repo' } },
    { bootstrap: { artifact_ref: 'invalid' } },
    { secret_refs: ['grant://x'] },
  ]) {
    await assert.rejects(fabric.prepare({ ...request, ...unsafe }), Error);
  }
  assert.equal(sdk.calls.some((call) => call[0] === 'create'), false);
});
