import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createDaytonaTargetFabric,
  DaytonaRuntimeConfigError,
} from '../../packages/targets/src/index.js';

const KEY = `dtn_${'a'.repeat(64)}`;

function fakeSdk(seen, { constructorError } = {}) {
  class Daytona {
    constructor(config) {
      seen.config = config;
      if (constructorError) throw constructorError;
    }

    async get() {
      const error = new Error('missing');
      error.name = 'DaytonaNotFoundError';
      throw error;
    }
    async create(params) {
      seen.create = params;
      return {
        id: 'box-runtime-1',
        name: params.name,
        state: 'started',
        cpu: params.resources?.cpu,
        memory: params.resources?.memory,
        disk: params.resources?.disk,
      };
    }
  }

  return {
    Daytona,
    Image: {
      base(ref) {
        seen.image = ref;
        return { kind: 'image', ref };
      },
    },
  };
}

test('runtime composition reads Daytona credentials only from service env', async () => {
  const seen = {};
  const fabric = await createDaytonaTargetFabric({
    env: {
      COMMANDER_DAYTONA_TARGETS: '1',
      DAYTONA_API_KEY: KEY,
      DAYTONA_API_URL: 'https://app.daytona.io/api',
      DAYTONA_TARGET: 'eu',
    },
    loadSdk: async () => fakeSdk(seen),
  });

  const target = await fabric.prepare({
    request_id: 'req-runtime-1',
    provider: 'daytona',
    profile: 'ci',
    name: 'ci-runtime-1',
    ttl_minutes: 30,
    secret_refs: [],
  });

  assert.equal(seen.config.apiKey, KEY);
  assert.equal(seen.config.target, 'eu');
  assert.equal(seen.config.otelEnabled, false);
  assert.equal(seen.image, 'ubuntu:24.04');
  assert.deepEqual(seen.create.resources, { cpu: 2, memory: 4, disk: 8 });
  assert.equal(target.evidence.profile_match, true);
  assert.equal(JSON.stringify(target).includes(KEY), false);
});
test('runtime composition is disabled unless Commander Daytona targets are explicitly enabled', async () => {
  let loaded = false;
  await assert.rejects(
    createDaytonaTargetFabric({
      env: { DAYTONA_API_KEY: KEY, DAYTONA_TARGET: 'eu' },
      loadSdk: async () => { loaded = true; return fakeSdk({}); },
    }),
    /COMMANDER_DAYTONA_TARGETS=1/,
  );
  assert.equal(loaded, false);
});

test('runtime composition fails before SDK load when service credential is missing', async () => {
  let loaded = false;
  await assert.rejects(
    createDaytonaTargetFabric({
      env: { COMMANDER_DAYTONA_TARGETS: '1', DAYTONA_TARGET: 'eu' },
      loadSdk: async () => {
        loaded = true;
        return fakeSdk({});
      },
    }),
    DaytonaRuntimeConfigError,
  );
  assert.equal(loaded, false);
});

test('runtime composition rejects non-EU Daytona target', async () => {
  await assert.rejects(
    createDaytonaTargetFabric({
      env: { COMMANDER_DAYTONA_TARGETS: '1', DAYTONA_API_KEY: KEY, DAYTONA_TARGET: 'us' },
      loadSdk: async () => fakeSdk({}),
    }),
    /DAYTONA_TARGET must be eu/,
  );
});
test('SDK initialization failures never echo provider credentials', async () => {
  let message = '';
  try {
    await createDaytonaTargetFabric({
      env: { COMMANDER_DAYTONA_TARGETS: '1', DAYTONA_API_KEY: KEY, DAYTONA_TARGET: 'eu' },
      loadSdk: async () => fakeSdk({}, { constructorError: new Error(`bad credential ${KEY}`) }),
    });
  } catch (error) {
    message = String(error?.message || error);
  }
  assert.match(message, /Daytona SDK initialization failed/);
  assert.equal(message.includes(KEY), false);
});
test('pinned official Daytona SDK exposes the runtime seam', async () => {
  const sdk = await import('@daytona/sdk');
  assert.equal(typeof sdk.Daytona, 'function');
  assert.equal(typeof sdk.Image?.base, 'function');
});
