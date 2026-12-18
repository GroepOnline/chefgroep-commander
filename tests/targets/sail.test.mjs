import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SailSandboxProvider,
  createSailTargetFabric,
  TargetFabric,
} from '../../packages/targets/src/index.js';

const request = {
  request_id: 'sail-req-1',
  provider: 'sail',
  profile: 'ci',
  name: 'sail-ci-1',
  ttl_minutes: 15,
  disposable: true,
  secret_refs: [],
};

// Deliberately model the public SDK 0.17.2 accessors. There is no box.info,
// and get() accepts an ID only; name lookup is a filtered, bounded page.
function fakeSdk() {
  const calls = [];
  const boxes = new Map();
  const sdk = {
    calls,
    boxes,
    Client: { fromConfig: ({ apiKey }) => ({ keyPresent: Boolean(apiKey) }) },
    App: {
      async find(name, options) {
        calls.push(['app', name, options.mintIfMissing]);
        return { id: 'app-test', name };
      },
    },
    Sailbox: {
      async listPage(options) {
        calls.push(['list', options]);
        const items = [...boxes.values()].filter(
          (box) => box.name === options.name && box.appId === options.appId
        );
        return {
          items: items.slice(0, options.limit),
          total: items.length,
          hasMore: items.length > options.limit,
        };
      },
      async get(id) {
        const box = boxes.get(id);
        if (!box) throw new Error('unknown ID');
        return box;
      },
      async create(options) {
        calls.push(['create', options]);
        const box = {
          sailboxId: 'sb-test-1',
          name: options.name,
          appId: options.app.id,
          status: 'running',
          expiresAt: new Date(Date.now() + options.maxLifetimeSeconds * 1000),
          async pause() {
            box.status = 'paused';
          },
          async resume() {
            box.status = 'running';
          },
          async terminate() {
            calls.push(['terminate']);
            box.status = 'terminated';
          },
          async exec(argv, opts) {
            calls.push(['exec', argv, opts]);
            return {
              stdout: (async function* helloStdout() {
                yield 'hello';
              })(),
              stderr: (async function* emptyStderr() {})(),
              async wait() {
                return { exitCode: 0 };
              },
              async cancel(options) {
                calls.push(['cancel', options]);
              },
              close() {
                calls.push(['close']);
              },
            };
          },
        };
        boxes.set(box.sailboxId, box);
        return box;
      },
    },
  };
  return sdk;
}

function setup(sdk = fakeSdk(), options = {}) {
  const provider = new SailSandboxProvider({
    sdk,
    app: 'chef',
    apiKey: 'test-service-key',
    ...options,
  });
  return { sdk, provider, fabric: new TargetFabric({ providers: [provider] }) };
}

test('Sail rejects disabled or missing configuration before importing SDK', async () => {
  let imported = false;
  for (const env of [
    { COMMANDER_SAIL_TARGETS: '0' },
    { COMMANDER_SAIL_TARGETS: '1', COMMANDER_SAIL_APP: 'chef' },
  ]) {
    await assert.rejects(
      createSailTargetFabric({
        env,
        loadSdk: async () => {
          imported = true;
        },
      }),
      Error
    );
  }
  assert.equal(imported, false);
});

test('Sail App.find stall is bounded by the provisioning deadline', async () => {
  const sdk = fakeSdk();
  sdk.App.find = () => new Promise(() => {});
  const { provider } = setup(sdk, { deadlineMs: 30 });
  await assert.rejects(provider.prepare(request), /Sail app lookup deadline exceeded/);
});

test('Sail resolves the existing app and verifies bounded TTL and lifecycle states', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  assert.equal(target.target_id, 'ephemeral:sail:sb-test-1');
  assert.equal(target.state, 'started');
  assert.deepEqual(sdk.calls[0], ['app', 'chef', false]);
  const listed = sdk.calls.find((call) => call[0] === 'list')[1];
  assert.equal(listed.name, request.name);
  assert.equal(listed.appId, 'app-test');
  assert.equal(listed.limit, 1);
  const created = sdk.calls.find((call) => call[0] === 'create')[1];
  assert.equal(created.app.id, 'app-test');
  assert.equal(created.maxLifetimeSeconds, 900);
  assert.equal((await fabric.status(target)).state, 'started');
  assert.equal(
    (await fabric.executeCommand(target, { command: ['echo', 'hello'] })).stdout,
    'hello'
  );
  assert.equal((await fabric.pause(target)).state, 'paused');
  assert.equal((await fabric.resume(target)).state, 'started');
  await assert.rejects(fabric.prepare(request), /already exists/);
  assert.equal((await fabric.destroy(target)).state, 'destroyed');
});

test('Sail rejects unsafe requests without creating a resource', async () => {
  const { sdk, fabric, provider } = setup();
  for (const unsafe of [
    { disposable: false },
    { profile: 'browser' },
    { workspace: { path: 'repo' } },
    { bootstrap: { artifact_ref: 'invalid' } },
    { secret_refs: ['grant://x'] },
    { ttl_minutes: 0 },
  ]) {
    await assert.rejects(fabric.prepare({ ...request, ...unsafe }), Error);
  }
  await assert.rejects(provider.prepare({ ...request, ttl_minutes: undefined }), /ttl_minutes/);
  assert.equal(
    sdk.calls.some((call) => call[0] === 'create'),
    false
  );
});

test('Sail cleans up non-running and unbounded creations without advertising capabilities', async () => {
  for (const change of [
    (box) => {
      box.status = 'failed';
    },
    (box) => {
      box.expiresAt = undefined;
    },
    (box) => {
      box.expiresAt = new Date(Date.now() + 900_000_000);
    },
  ]) {
    const sdk = fakeSdk();
    const original = sdk.Sailbox.create;
    sdk.Sailbox.create = async (options) => {
      const box = await original(options);
      change(box);
      return box;
    };
    await assert.rejects(
      setup(sdk).fabric.prepare(request),
      (error) => error.cleanup === 'succeeded'
    );
    assert.equal(sdk.calls.filter((call) => call[0] === 'terminate').length, 1);
  }
});

test('Sail provisioning calls are bounded so a stalled API cannot hang prepare', async () => {
  const lookup = fakeSdk();
  lookup.Sailbox.listPage = () => new Promise(() => {});
  await assert.rejects(
    setup(lookup, { deadlineMs: 25 }).fabric.prepare(request),
    /Sail name lookup deadline exceeded/
  );
  assert.equal(
    lookup.calls.some((call) => call[0] === 'create'),
    false,
    'a stalled name lookup must not create a resource'
  );

  const create = fakeSdk();
  create.Sailbox.create = () => new Promise(() => {});
  const fabric = setup(create, { deadlineMs: 25 }).fabric;
  await assert.rejects(
    fabric.prepare(request),
    (error) => error.cleanup === 'manual-reconciliation-required'
  );
  // A timed-out create is uncertain, not absent: the name stays reserved until
  // an operator reconciles, and the retry fails closed.
  await assert.rejects(fabric.prepare(request), /requires reconciliation/);
});

test('Sail lookup and lifecycle transitions share the provisioning deadline', async () => {
  const sdk = fakeSdk();
  const { fabric } = setup(sdk, { deadlineMs: 25 });
  const target = await fabric.prepare(request);
  const box = sdk.boxes.get(target.provider_ref.id);
  box.pause = () => new Promise(() => {});
  await assert.rejects(fabric.pause(target), /lifecycle transition deadline exceeded: pause/);
  sdk.Sailbox.get = () => new Promise(() => {});
  await assert.rejects(fabric.status(target), /Sail sandbox lookup deadline exceeded/);
});

test('Sail rejects an out-of-range provisioning deadline', () => {
  for (const deadlineMs of [0, -1, 120_001, 1.5, 'soon']) {
    assert.throws(
      () =>
        new SailSandboxProvider({
          sdk: fakeSdk(),
          app: 'chef',
          apiKey: 'test-service-key',
          deadlineMs,
        }),
      /provisioning deadline/
    );
  }
});

test('Sail prevents concurrent and ambiguous creation retries', async () => {
  const sdk = fakeSdk();
  let release;
  sdk.Sailbox.create = () =>
    new Promise((_, reject) => {
      release = reject;
    });
  const { fabric } = setup(sdk);
  const first = fabric.prepare(request);
  await assert.rejects(fabric.prepare(request), /reconciliation/);
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  release(new Error('transport failed after create'));
  await assert.rejects(first, (error) => error.cleanup === 'manual-reconciliation-required');
  await assert.rejects(fabric.prepare(request), /reconciliation/);
});

test('Sail lifecycle operations verify identity and resulting state', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  const box = sdk.boxes.get(target.provider_ref.id);
  box.pause = async () => {};
  await assert.rejects(fabric.pause(target), /not verified/);
  box.appId = 'other-app';
  await assert.rejects(fabric.executeCommand(target, { command: ['true'] }), /identity/);
  assert.equal(
    sdk.calls.some((call) => call[0] === 'exec'),
    false
  );
});

test('Sail decodes split UTF-8 bytes and closes successful handles', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  const box = sdk.boxes.get(target.provider_ref.id);
  const original = box.exec;
  box.exec = async (...args) => {
    const proc = await original(...args);
    const data = Buffer.from('€😀');
    proc.stdout = (async function* splitUtf8Stdout() {
      for (const byte of data) yield Uint8Array.of(byte);
    })();
    return proc;
  };
  assert.equal((await fabric.executeCommand(target, { command: ['echo'] })).stdout, '€😀');
  assert.equal(sdk.calls.filter((call) => call[0] === 'close').length, 1);
  const opts = sdk.calls.find((call) => call[0] === 'exec')[2];
  assert.equal(opts.outputBufferBytes, 65536);
  assert.equal(opts.timeoutSeconds, 30);
});

test('Sail cancels on combined output overflow and incomplete results', async () => {
  for (const failure of ['combined', 'oversized', 'truncated', 'exit', 'stream']) {
    const { sdk, fabric } = setup();
    const target = await fabric.prepare(request);
    const box = sdk.boxes.get(target.provider_ref.id);
    const original = box.exec;
    box.exec = async (...args) => {
      const proc = await original(...args);
      if (failure === 'combined') {
        proc.stdout = (async function* budgetStdout() {
          yield Buffer.alloc(40000);
        })();
        proc.stderr = (async function* budgetStderr() {
          yield Buffer.alloc(40000);
        })();
      } else if (failure === 'oversized')
        proc.stdout = (async function* oversizedStdout() {
          yield Buffer.alloc(65537);
        })();
      else if (failure === 'stream')
        proc.stdout = (async function* failingStdout() {
          throw new Error('stream broken');
        })();
      else
        proc.wait = async () =>
          failure === 'truncated' ? { exitCode: 0, stdoutTruncated: true } : {};
      return proc;
    };
    await assert.rejects(fabric.executeCommand(target, { command: ['echo'] }), Error);
    assert.deepEqual(
      sdk.calls.find((call) => call[0] === 'cancel'),
      ['cancel', { force: true }]
    );
    assert.equal(sdk.calls.filter((call) => call[0] === 'close').length, 1);
  }
});

test('Sail command deadline cancels an unresponsive command', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  const box = sdk.boxes.get(target.provider_ref.id);
  const original = box.exec;
  box.exec = async (...args) => {
    const proc = await original(...args);
    proc.wait = () => new Promise(() => {});
    return proc;
  };
  await assert.rejects(
    fabric.executeCommand(target, { command: ['sleep', '10'], timeout_ms: 50 }),
    /deadline/
  );
  assert.deepEqual(
    sdk.calls.find((call) => call[0] === 'cancel'),
    ['cancel', { force: true }]
  );
});

test('Sail validates command limits before starting execution', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  for (const unsafe of [
    { command: [] },
    { command: ['x\0y'] },
    { command: ['true'], timeout_ms: 0 },
    { command: ['true'], timeout_ms: 300001 },
  ]) {
    await assert.rejects(fabric.executeCommand(target, unsafe), /Sail/);
  }
  assert.equal(
    sdk.calls.some((call) => call[0] === 'exec'),
    false
  );
});

test('Sail does not delete an unverified or foreign sandbox identity', async () => {
  const sdk = fakeSdk();
  const create = sdk.Sailbox.create;
  sdk.Sailbox.create = async (options) => {
    const box = await create(options);
    box.appId = 'other';
    return box;
  };
  await assert.rejects(
    setup(sdk).fabric.prepare(request),
    (error) => error.cleanup === 'manual-reconciliation-required'
  );
  assert.equal(
    sdk.calls.some((call) => call[0] === 'terminate'),
    false
  );
});

test('Sail requires terminal cleanup readback before claiming success', async () => {
  const sdk = fakeSdk();
  const create = sdk.Sailbox.create;
  sdk.Sailbox.create = async (options) => {
    const box = await create(options);
    box.status = 'failed';
    box.terminate = async () => {};
    return box;
  };
  await assert.rejects(setup(sdk).fabric.prepare(request), (error) => error.cleanup === 'failed');
});

test('Sail includes lookup and late process start in its deadline', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  const box = sdk.boxes.get(target.provider_ref.id);
  const exec = box.exec;
  let resolveStart;
  box.exec = (...args) =>
    new Promise((resolve) => {
      resolveStart = async () => resolve(await exec(...args));
    });
  await assert.rejects(
    fabric.executeCommand(target, { command: ['sleep'], timeout_ms: 20 }),
    /start deadline.*reconciliation/
  );
  await resolveStart();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    sdk.calls.find((call) => call[0] === 'cancel'),
    ['cancel', { force: true }]
  );
  assert.equal(sdk.calls.filter((call) => call[0] === 'close').length, 1);
  sdk.Sailbox.get = () => new Promise(() => {});
  await assert.rejects(
    fabric.executeCommand(target, { command: ['true'], timeout_ms: 5 }),
    /lookup deadline/
  );
});

test('Sail bounds cancellation and closes even when cancel or close fails', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  const box = sdk.boxes.get(target.provider_ref.id);
  let closed = false;
  box.exec = async () => ({
    stdout: (async function* outputFailure() {
      throw new Error('output error');
    })(),
    stderr: (async function* emptyFailedStderr() {})(),
    wait: async () => ({ exitCode: 0 }),
    cancel: () => new Promise(() => {}),
    close() {
      closed = true;
      throw new Error('close error');
    },
  });
  await assert.rejects(
    fabric.executeCommand(target, { command: ['echo'] }),
    /cancellation is unverified/
  );
  assert.equal(closed, true);
});

test('Sail cannot return success after a synchronous completion exhausts the deadline', async () => {
  const { sdk, fabric } = setup();
  const target = await fabric.prepare(request);
  const box = sdk.boxes.get(target.provider_ref.id);
  const exec = box.exec;
  box.exec = async (...args) => {
    const proc = await exec(...args);
    proc.wait = () => {
      const until = Date.now() + 40;
      while (Date.now() < until) {
        /* Simulate synchronous native completion. */
      }
      return Promise.resolve({ exitCode: 0 });
    };
    return proc;
  };
  await assert.rejects(
    fabric.executeCommand(target, { command: ['echo'], timeout_ms: 20 }),
    /deadline/
  );
  assert.ok(sdk.calls.some((call) => call[0] === 'cancel'));
});
