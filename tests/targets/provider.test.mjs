import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DaytonaSandboxProvider,
  TargetFabric,
  TargetPolicyError,
  TargetProvisionError,
} from '../../packages/targets/src/index.js';

class FakeSandbox {
  constructor({ id, name, state = 'stopped', cpu = 1, memory = 1, disk = 3, public: isPublic, domainAllowList }) {
    Object.assign(this, { id, name, state, cpu, memory, disk, public: isPublic, domainAllowList });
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
      public: params.public,
      domainAllowList: params.domainAllowList,
    });
    this.boxes.set(box.name, box);
    return box;
  }
}

function fabric(client, options = {}) {
  return new TargetFabric({
    providers: [new DaytonaSandboxProvider({
      client,
      imageFactory: (image) => ({ base: image }),
      dashboardUrl: 'https://app.daytona.io/dashboard/sandboxes',
      ...options,
    })],
  });
}

const request = {
  request_id: 'req-1',
  provider: 'daytona',
  profile: 'ci',
  name: 'ci-req-1',
  ttl_minutes: 30,
  labels: { repo: 'ExampleOrg/example' },
  secret_refs: [],
};

test('target.prepare rejects non-object labels before provider dispatch', async () => {
  for (const labels of ['ab', ['x']]) {
    const client = new FakeDaytona();
    await assert.rejects(
      fabric(client).prepare({ ...request, request_id: `labels-${typeof labels}`, labels }),
      /labels must be an object/,
    );
    assert.equal(client.created.length, 0);
  }
});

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

test('browser profile starts Daytona computer use, verifies a browser, and returns only brokered access', async () => {
  const client = new FakeDaytona();
  const browserCalls = [];
  const processChecks = new Map();
  const originalCreate = client.create.bind(client);
  client.create = async (params) => {
    const box = await originalCreate(params);
    box.computerUse = {
      async start() { return { message: 'started' }; },
      async getProcessStatus(name) {
        const count = (processChecks.get(name) ?? 0) + 1;
        processChecks.set(name, count);
        return { processName: name, running: name !== 'xvfb' || count > 1 };
      },
    };
    box.process = {
      async executeCommand(command, cwd, env, timeout) {
        browserCalls.push({ command, cwd, env, timeout });
        return { exitCode: 0, result: '/usr/bin/chromium\n' };
      },
    };
    return box;
  };
  const target = await fabric(client, { sleep: async () => {}, desktopReadinessDelayMs: 0 }).prepare({
    request_id: 'desktop-1', provider: 'daytona', profile: 'browser', name: 'desktop-1',
    ttl_minutes: 45, disposable: true, secret_refs: [],
  });

  assert.equal('resources' in client.created[0], false);
  assert.equal('image' in client.created[0], false);
  assert.equal(client.created[0].public, false);
  assert.equal(client.created[0].domainAllowList, 'example.com,www.example.com,chefgroep.online,www.chefgroep.online');
  assert.equal(client.created[0].ttlMinutes, 45);
  assert.equal(client.boxes.get('desktop-1').calls.some((call) => Array.isArray(call) && call[0] === 'ttl'), false);
  assert.equal(processChecks.get('xvfb'), 2);
  assert.equal(browserCalls.length, 1);
  assert.equal(browserCalls[0].timeout, 10);
  assert.match(browserCalls[0].command, /chromium/);
  assert.deepEqual(target.desktop, {
    ready: true,
    access: {
      mode: 'provider-dashboard-vnc',
      dashboard_url: 'https://app.daytona.io/dashboard/sandboxes',
      authentication: 'provider-dashboard-session',
    },
    browser: { available: true, launcher: 'provider-verified' },
    artifacts: { export: 'digest-ref-only' },
  });
  assert.ok(target.capabilities.includes('desktop.input.keyboard'));
  assert.ok(target.capabilities.includes('browser.interactive'));
  assert.equal(JSON.stringify(target).includes('dtn_'), false);
});

test('browser profile rejects TTLs over 60 minutes before provider lookup', async () => {
  const client = new FakeDaytona();
  await assert.rejects(
    fabric(client).prepare({
      request_id: 'desktop-long', provider: 'daytona', profile: 'browser', name: 'desktop-long',
      ttl_minutes: 61, disposable: true, secret_refs: [],
    }),
    /TTL must not exceed 60 minutes/,
  );
  assert.equal(client.created.length, 0);
});

test('browser profile rejects non-disposable named requests before provider lookup', async () => {
  const client = new FakeDaytona();
  let lookups = 0;
  client.get = async () => {
    lookups += 1;
    throw new Error('browser profile must not look up reusable targets');
  };
  await assert.rejects(
    fabric(client).prepare({
      request_id: 'desktop-named', provider: 'daytona', profile: 'browser', name: 'desktop-named',
      ttl_minutes: 30, secret_refs: [],
    }),
    /browser profile requires a disposable target/,
  );
  assert.equal(lookups, 0);
  assert.equal(client.created.length, 0);
});

test('browser profile never reuses an existing disposable target', async () => {
  const box = new FakeSandbox({ id: 'existing-desktop', name: 'desktop-existing', state: 'started' });
  const client = new FakeDaytona([box]);
  let failure;
  try {
    await fabric(client).prepare({
      request_id: 'desktop-existing', provider: 'daytona', profile: 'browser', name: 'desktop-existing',
      ttl_minutes: 30, disposable: true, secret_refs: [],
    });
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof TargetPolicyError);
  assert.equal(failure.stage, 'lookup');
  assert.equal(failure.cleanup, 'preserved_existing');
  assert.equal(box.calls.includes('start'), false);
  assert.equal(box.calls.includes('delete'), false);
});

test('browser profile deletes a target with refreshed public or domain mismatch', async () => {
  for (const mutation of [
    (box) => { box.public = true; },
    (box) => { box.domainAllowList = 'example.com,chefgroep.online'; },
  ]) {
    const client = new FakeDaytona();
    const originalCreate = client.create.bind(client);
    client.create = async (params) => {
      const box = await originalCreate(params);
      mutation(box);
      return box;
    };
    let failure;
    try {
      await fabric(client).prepare({
        request_id: 'desktop-network-mismatch', provider: 'daytona', profile: 'browser', name: 'desktop-network-mismatch',
        ttl_minutes: 30, disposable: true, secret_refs: [],
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof TargetPolicyError);
    assert.equal(failure.stage, 'desktop');
    assert.equal(failure.cleanup, 'deleted_disposable');
    assert.match(failure.message, /required private desktop network policy/);
    const box = client.boxes.get('desktop-network-mismatch');
    assert.ok(box.calls.includes('refresh'));
    assert.ok(box.calls.includes('delete'));
  }
});

test('browser profile rejects refreshed CIDR or block-all network policy', async () => {
  for (const mutation of [
    (box) => { box.networkAllowList = '0.0.0.0/0'; },
    (box) => { box.networkBlockAll = true; },
  ]) {
    const client = new FakeDaytona();
    const originalCreate = client.create.bind(client);
    client.create = async (params) => {
      const box = await originalCreate(params);
      mutation(box);
      box.computerUse = {
        async start() {},
        async getProcessStatus(name) { return { processName: name, running: true }; },
      };
      box.process = { async executeCommand() { return { exitCode: 0, result: '/usr/bin/chromium\n' }; } };
      return box;
    };
    let failure;
    try {
      await fabric(client).prepare({
        request_id: 'desktop-network-extra', provider: 'daytona', profile: 'browser', name: 'desktop-network-extra',
        ttl_minutes: 30, disposable: true, secret_refs: [],
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof TargetPolicyError);
    assert.equal(failure.stage, 'desktop');
    assert.equal(failure.cleanup, 'deleted_disposable');
  }
});

test('browser profile rejects stale computer-use start acknowledgement', async () => {
  const client = new FakeDaytona();
  let browserProbeCalled = false;
  const originalCreate = client.create.bind(client);
  client.create = async (params) => {
    const box = await originalCreate(params);
    box.computerUse = {
      async start() { return { message: 'started' }; },
      async getProcessStatus(name) { return { processName: name, running: name !== 'xvfb' }; },
    };
    box.process = { async executeCommand() { browserProbeCalled = true; throw new Error('browser probe must not run'); } };
    return box;
  };
  let failure;
  try {
    await fabric(client, { sleep: async () => {}, desktopReadinessAttempts: 2, desktopReadinessDelayMs: 0 }).prepare({
      request_id: 'desktop-stale-status', provider: 'daytona', profile: 'browser', name: 'desktop-stale-status',
      ttl_minutes: 30, disposable: true, secret_refs: [],
    });
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof TargetPolicyError);
  assert.equal(failure.stage, 'desktop');
  assert.equal(failure.cleanup, 'deleted_disposable');
  assert.match(failure.message, /processes not ready: xvfb/);
  assert.equal(browserProbeCalled, false);
  assert.ok(client.boxes.get('desktop-stale-status').calls.includes('delete'));
});

test('browser profile rejects a private workspace before provider lookup', async () => {
  const client = new FakeDaytona();
  await assert.rejects(
    fabric(client).prepare({
      request_id: 'desktop-private', provider: 'daytona', profile: 'browser', name: 'desktop-private',
      ttl_minutes: 30, disposable: true, secret_refs: [], workspace: { path: 'repo' },
    }),
    /forbids secrets, workspaces, and bootstrap artifacts/,
  );
  assert.equal(client.created.length, 0);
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
  assert.ok(failure instanceof TargetPolicyError);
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

test('desktop readiness rejects running reports for the wrong or unnamed process', async () => {
  for (const [index, returnedName] of ['xfce4', undefined].entries()) {
    const client = new FakeDaytona();
    let browserProbeCalled = false;
    const originalCreate = client.create.bind(client);
    client.create = async (params) => {
      const box = await originalCreate(params);
      box.computerUse = {
        async start() { return { message: 'started' }; },
        async getProcessStatus(name) {
          return { processName: name === 'xvfb' ? returnedName : name, running: true };
        },
      };
      box.process = {
        async executeCommand() {
          browserProbeCalled = true;
          return { exitCode: 0, result: '/usr/bin/chromium\n' };
        },
      };
      return box;
    };
    const name = `desktop-process-identity-${index}`;



    let failure;
    try {
      await fabric(client, { sleep: async () => {}, desktopReadinessAttempts: 2, desktopReadinessDelayMs: 0 }).prepare({
        request_id: name, provider: 'daytona', profile: 'browser', name,
        ttl_minutes: 30, disposable: true, secret_refs: [],
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof TargetPolicyError, 'untrusted process identity accepted');
    assert.equal(failure.stage, 'desktop');
    assert.equal(failure.cleanup, 'deleted_disposable');
    assert.match(failure.message, /processes not ready: xvfb/);
    assert.equal(browserProbeCalled, false);
    assert.ok(client.boxes.get(name).calls.includes('delete'));
  }
});

test('browser readiness configuration rejects unbounded and invalid polling before provisioning', () => {
  const client = new FakeDaytona();
  for (const attempts of [0, -1, 1.5, Infinity, NaN, 121]) {
    assert.throws(() => fabric(client, { desktopReadinessAttempts: attempts }), /readiness attempts/);
  }
  for (const delay of [-1, 0.5, Infinity, NaN, 60_001]) {
    assert.throws(() => fabric(client, { desktopReadinessDelayMs: delay }), /readiness delay/);
  }
  assert.throws(() => fabric(client, { sleep: null }), /readiness sleep/);
  assert.equal(client.created.length, 0);
});
