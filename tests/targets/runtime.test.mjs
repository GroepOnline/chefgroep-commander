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
      seen.get = true;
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

test('runtime composition accepts a configured Daytona target without ChefGroep region policy', async () => {
  const seen = {};
  await createDaytonaTargetFabric({
    env: { COMMANDER_DAYTONA_TARGETS: '1', DAYTONA_API_KEY: KEY, DAYTONA_TARGET: 'us' },
    loadSdk: async () => fakeSdk(seen),
  });
  assert.equal(seen.config.target, 'us');
});

test('runtime composition rejects malformed Daytona target identifiers', async () => {
  let loaded = false;
  await assert.rejects(
    createDaytonaTargetFabric({
      env: { COMMANDER_DAYTONA_TARGETS: '1', DAYTONA_API_KEY: KEY, DAYTONA_TARGET: '../eu' },
      loadSdk: async () => { loaded = true; return fakeSdk({}); },
    }),
    /DAYTONA_TARGET must be a lowercase target identifier/,
  );
  assert.equal(loaded, false);
});
test('runtime composition rejects an unapproved HTTPS Daytona API host', async () => {
  let loaded = false;
  await assert.rejects(
    createDaytonaTargetFabric({
      env: {
        COMMANDER_DAYTONA_TARGETS: '1',
        DAYTONA_API_KEY: KEY,
        DAYTONA_API_URL: 'https://untrusted.example/api',
        DAYTONA_TARGET: 'eu',
      },
      loadSdk: async () => { loaded = true; return fakeSdk({}); },
    }),
    /DAYTONA_API_URL host is not approved/,
  );
  assert.equal(loaded, false);
});
test('runtime composition accepts an explicitly approved self-hosted API host', async () => {
  const seen = {};
  await createDaytonaTargetFabric({
    env: {
      COMMANDER_DAYTONA_TARGETS: '1',
      DAYTONA_API_KEY: KEY,
      DAYTONA_API_URL: 'https://daytona.internal/api',
      DAYTONA_API_ALLOWED_HOSTS: 'daytona.internal',
      DAYTONA_TARGET: 'eu',
    },
    loadSdk: async () => fakeSdk(seen),
  });
  assert.equal(seen.config.apiUrl, 'https://daytona.internal/api');
});
test('self-hosted Daytona composition rejects browser profiles before provider lookup', async () => {
  const seen = {};
  const fabric = await createDaytonaTargetFabric({
    env: {
      COMMANDER_DAYTONA_TARGETS: '1', DAYTONA_API_KEY: KEY,
      DAYTONA_API_URL: 'https://daytona.internal/api', DAYTONA_API_ALLOWED_HOSTS: 'daytona.internal', DAYTONA_TARGET: 'eu',
    },
    loadSdk: async () => fakeSdk(seen),
  });
  await assert.rejects(
    fabric.prepare({
      request_id: 'self-hosted-browser', provider: 'daytona', profile: 'browser', name: 'self-hosted-browser',
      ttl_minutes: 30, disposable: true, secret_refs: [],
    }),
    /browser profile requires an authenticated dashboard integration/,
  );
  assert.equal(seen.get, undefined);
});
test('runtime composition rejects malformed approved-host policy before SDK load', async () => {
  let loaded = false;
  await assert.rejects(
    createDaytonaTargetFabric({
      env: {
        COMMANDER_DAYTONA_TARGETS: '1',
        DAYTONA_API_KEY: KEY,
        DAYTONA_API_URL: 'https://daytona.internal/api',
        COMMANDER_DAYTONA_APPROVED_API_HOSTS: 'https://daytona.internal/api',
        DAYTONA_TARGET: 'eu',
      },
      loadSdk: async () => { loaded = true; return fakeSdk({}); },
    }),
    /contains an invalid host/,
  );
  assert.equal(loaded, false);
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

test('pinned official Daytona SDK exposes the computer-use desktop API', async () => {
  const sdk = await import('@daytona/sdk');
  assert.equal(typeof sdk.ComputerUse?.prototype?.start, 'function');
  assert.equal(typeof sdk.ComputerUse?.prototype?.getStatus, 'function');
});
test('runtime composition rejects DAYTONA_OTEL_ENABLED=true before SDK load', async () => {
  let loaded = false;
  await assert.rejects(
    createDaytonaTargetFabric({
      env: {
        COMMANDER_DAYTONA_TARGETS: '1',
        DAYTONA_API_KEY: KEY,
        DAYTONA_TARGET: 'eu',
        DAYTONA_OTEL_ENABLED: 'true',
      },
      loadSdk: async () => { loaded = true; return fakeSdk({}); },
    }),
    /DAYTONA_OTEL_ENABLED=true is rejected/,
  );
  assert.equal(loaded, false);
});
test('runtime composition rejects DAYTONA_EXPERIMENTAL_OTEL_ENABLED=true before SDK load', async () => {
  let loaded = false;
  await assert.rejects(
    createDaytonaTargetFabric({
      env: {
        COMMANDER_DAYTONA_TARGETS: '1',
        DAYTONA_API_KEY: KEY,
        DAYTONA_TARGET: 'eu',
        DAYTONA_EXPERIMENTAL_OTEL_ENABLED: 'TRUE',
      },
      loadSdk: async () => { loaded = true; return fakeSdk({}); },
    }),
    /DAYTONA_EXPERIMENTAL_OTEL_ENABLED=true is rejected/,
  );
  assert.equal(loaded, false);
});
