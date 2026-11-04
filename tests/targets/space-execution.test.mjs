import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  SpaceCommandError,
  SpaceCommandExecutor,
  SpaceEventStream,
  SpaceSandboxProvider,
  SpaceHttpClient,
  SpaceRecoveryRequiredError,
  TargetFabric,
  TargetPolicyError,
} from '../../packages/targets/src/index.js';

const NOW = Date.parse('2026-10-17T06:00:00.000Z');
const expires_at = new Date(NOW + 60_000).toISOString();
const id = 'proc_test01';
const attach = {
  events_url: '/v1/sessions/proc_test01/events',
  token: 'scoped-event-bearer-only',
  expires_at,
  token_transport: ['first_frame'],
};
const target = {
  provider: 'space',
  target_id: 'ephemeral:space:sbx_test01',
  provider_ref: { id: 'sbx_test01' },
  disposable: true,
  evidence: { owner_principal: 'principal:operator', expires_at },
};
const args = {
  sessionId: id,
  processId: id,
  attach,
  timeoutMs: 1000,
};
const successSse = [
  'id: 1',
  'data: {"type":"attached"}',
  '',
  'id: 2',
  'data: {"type":"stdout","data_base64":"SGVsbG8gU1BBQ0U="}',
  '',
  'id: 3',
  'data: {"type":"process_exited","exit_code":0}',
  '',
  '',
].join('\n');

function stream(sse = successSse, options = {}) {
  const calls = [];
  const fetchImpl = async (url, settings) => {
    calls.push([url, settings]);
    return new Response(sse, {
      headers: { 'content-type': options.contentType ?? 'text/event-stream' },
      status: options.status ?? 200,
    });
  };
  return {
    calls,
    adapter: new SpaceEventStream({
      dataPlaneUrl: 'http://127.0.0.1:8090',
      fetchImpl,
      now: () => NOW,
    }),
  };
}

test('SPACE executes bounded SSE attach with session-scoped bearer, verified exit and no redirect', async () => {
  const { calls, adapter } = stream();
  const result = await adapter.attach(args);
  assert.deepEqual({
    session_id: result.session_id,
    process_id: result.process_id,
    exit_code: result.exit_code,
    stdout: result.stdout,
    verified: result.verified,
  }, {
    session_id: id,
    process_id: id,
    exit_code: 0,
    stdout: 'Hello SPACE',
    verified: true,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'http://127.0.0.1:8090/v1/sessions/proc_test01/events');
  assert.equal(calls[0][1].headers.Authorization, 'Bearer scoped-event-bearer-only');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(JSON.stringify(result).includes(attach.token), false);
});

test('SPACE attach rejects wrong session URL, expired token and invalid data-plane origin before network', async () => {
  const { calls, adapter } = stream();
  await assert.rejects(adapter.attach({ ...args, attach: { ...attach,
    events_url: 'https://malicious.invalid/steal' } }), SpaceCommandError);
  await assert.rejects(adapter.attach({ ...args, attach: { ...attach,
    expires_at: new Date(NOW).toISOString() } }), SpaceCommandError);
  await assert.rejects(adapter.attach({ ...args, sessionId: 'proc_other' }), SpaceCommandError);
  assert.equal(calls.length, 0);
  assert.throws(() => new SpaceEventStream({ dataPlaneUrl: 'http://space.example' }), TypeError);
  assert.throws(() => new SpaceEventStream({ dataPlaneUrl: 'https://space.example' }), TypeError);
  assert.doesNotThrow(() => new SpaceEventStream({ dataPlaneUrl: 'https://space.example',
    approvedHosts: ['space.example'] }));
});

test('SPACE attach fails closed for partial/malformed/error streams and nonzero exit', async () => {
  const rows = [
    ['data: {"type":"attached"}\n\n', 'SPACE_COMMAND_AMBIGUOUS'],
    ['data: {"type":"error"}\n\n', 'SPACE_COMMAND_AMBIGUOUS'],
    ['data: {"type":"attached"}\n\ndata: {"type":"resync_required"}\n\n', 'SPACE_COMMAND_AMBIGUOUS'],
    ['data: {"type":"attached"}\n\ndata: {"type":"process_exited","exit_code":1}\n\n', 'SPACE_COMMAND_EXIT'],
    ['data: {"type":"attached"}\n\ndata: {"type":"stdout","data_base64":"bad==="}\n\n', 'SPACE_COMMAND_AMBIGUOUS'],
    ['data: {"type":"attached"}\n\ndata: {"type":"attached"}\n\n', 'SPACE_COMMAND_AMBIGUOUS'],
  ];
  for (const [body, code] of rows) {
    await assert.rejects(stream(body).adapter.attach(args), (error) => {
      assert.ok(error instanceof SpaceCommandError);
      assert.equal(error.code, code);
      return true;
    });
  }
  await assert.rejects(stream(successSse).adapter.attach({ ...args, maxOutputBytes: 3 }),
    SpaceCommandError);
  await assert.rejects(stream(successSse, { contentType: 'application/json' }).adapter.attach(args),
    SpaceCommandError);
});

test('SPACE permits coalesced SSE reads containing many separately bounded events', async () => {
  const outputEvents = Array.from({ length: 3500 }, () =>
    'data: {"type":"stdout","data_base64":"YQ=="}\n\n');
  const body = [
    'data: {"type":"attached"}\n\n',
    ...outputEvents,
    'data: {"type":"process_exited","exit_code":0}\n\n',
  ].join('');
  assert.ok(Buffer.byteLength(body) > 128 * 1024, 'regression requires one over-128KiB coalesced read');
  const result = await stream(body).adapter.attach(args);
  assert.equal(result.verified, true);
  assert.equal(result.stdout, 'a'.repeat(3500));
  assert.equal(result.output_bytes, 3500);
});

test('SPACE rejects a genuinely oversized SSE event without relaxing per-frame limits', async () => {
  const huge = 'data: ' + 'x'.repeat(129 * 1024) + '\n\n';
  await assert.rejects(stream('data: {"type":"attached"}\n\n' + huge).adapter.attach(args),
    (error) => error instanceof SpaceCommandError &&
      /frame exceeds size limit/.test(error.message));
});

test('SPACE command executor requires explicit authority, identity, running state and expiry', async () => {
  const calls = [];
  let allowed = true;
  let state = 'running';
  const executor = new SpaceCommandExecutor({
    now: () => NOW,
    client: {
      async get(sb) { calls.push(['get', sb]); return { sandbox_id: sb, status: state,
        metadata: { commander_managed: 'disposable-v1', commander_owner: 'principal:operator',
          commander_expires_at: expires_at } }; },
      async command(sb, body, key) {
        calls.push(['command', sb, body, key]);
        return { session_id: id, process_id: id, attach };
      },
    },
    stream: {
      async attach(values) { calls.push(['attach', values]); return { verified: true, exit_code: 0 }; },
    },
    authorize: async (grant) => {
      calls.push(['authorize', grant]);
      return allowed;
    },
  });
  const commandArgs = {
    command: ['sh', '-c', 'printf ok'],
    timeout_ms: 5000,
    request_id: 'run-1',
    owner_principal: 'principal:operator',
  };
  assert.equal((await executor.execute(target, commandArgs)).verified, true);
  assert.deepEqual(calls.map(([method]) => method), ['authorize', 'get', 'command', 'attach']);
  assert.match(calls[2][3], /^[a-f0-9]{64}$/);
  assert.equal(calls[2][2].timeout, '5s');
  allowed = false;
  await assert.rejects(executor.execute(target, commandArgs), TargetPolicyError);
  assert.equal(calls.filter(([method]) => method === 'command').length, 1);
  allowed = true;
  state = 'paused';
  await assert.rejects(executor.execute(target, commandArgs), TargetPolicyError);
  state = 'running';
  await assert.rejects(executor.execute(target, { ...commandArgs, owner_principal: 'other' }), TargetPolicyError);
  await assert.rejects(executor.execute({ ...target, target_id: 'ephemeral:space:sbx_another' },
    commandArgs), TargetPolicyError);
  await assert.rejects(executor.execute({ ...target, evidence: { ...target.evidence,
    expires_at: new Date(NOW - 1).toISOString() } }, commandArgs), TargetPolicyError);
});

test('SPACE command replay under one request_id keeps one payload and refuses a changed command', async () => {
  const calls = [];
  const executor = new SpaceCommandExecutor({
    now: () => NOW,
    client: {
      async get(sb) { calls.push(['get', sb]); return { sandbox_id: sb, status: 'running',
        metadata: { commander_managed: 'disposable-v1', commander_owner: 'principal:operator',
          commander_expires_at: expires_at } }; },
      async command(sb, body, key) {
        calls.push(['command', sb, body, key]);
        return { session_id: id, process_id: id, attach };
      },
    },
    stream: {
      async attach(values) { calls.push(['attach', values]); return { verified: true, exit_code: 0 }; },
    },
    async authorize() { return true; },
  });
  const first = {
    command: ['sh', '-c', 'printf one'],
    timeout_ms: 5000,
    request_id: 'run-stable',
    owner_principal: 'principal:operator',
  };
  await executor.execute(target, first);
  assert.equal(calls.filter(([method]) => method === 'command').length, 1);
  // Identical replay re-issues the same body under the same deterministic key.
  await executor.execute(target, first);
  const commandCalls = calls.filter(([method]) => method === 'command');
  assert.equal(commandCalls.length, 2, 'identical replay goes to the remote idempotency key');
  assert.equal(commandCalls[0][3], commandCalls[1][3], 'same request_id always yields the same Idempotency-Key');
  assert.deepEqual(commandCalls[0][2], commandCalls[1][2], 'same request_id always yields the same command body');
  await assert.rejects(
    executor.execute(target, { ...first, command: ['sh', '-c', 'printf two'] }),
    TargetPolicyError,
  );
  assert.equal(calls.filter(([method]) => method === 'command').length, 2,
    'a changed command never silently becomes a second command');
  // 4501ms and 5000ms both serialize to 5s remotely, but cannot replay under one ID.
  await assert.rejects(
    executor.execute(target, { ...first, timeout_ms: 4501 }),
    TargetPolicyError,
  );
  assert.equal(calls.filter(([method]) => method === 'command').length, 2,
    'a changed millisecond deadline must not reuse an existing request_id');
  // Distinct request_id still yields a fresh deterministic Idempotency-Key.
  await executor.execute(target, { ...first, request_id: 'run-two' });
  const keys = new Set(calls.filter(([method]) => method === 'command').map(([, , , key]) => key));
  assert.equal(keys.size, 2, 'two distinct request identities, two distinct Idempotency-Keys');
});

test('SPACE HTTP client POST command uses deterministic idempotency and never follows redirects', async () => {
  const calls = [];
  const client = new SpaceHttpClient({
    apiUrl: 'https://space.example',
    token: 'management-token-for-tests',
    fetchImpl: async (url, init) => {
      calls.push([url, init]);
      return new Response(JSON.stringify({ session_id: id, process_id: id, attach }), {
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const key = 'a'.repeat(64);
  const result = await client.command('sbx_test01', { command: ['true'], timeout: '10s' }, key);
  assert.equal(result.session_id, id);
  assert.equal(calls[0][0], 'https://space.example/v1/sandboxes/sbx_test01/commands');
  assert.equal(calls[0][1].method, 'POST');
  assert.equal(calls[0][1].headers['Idempotency-Key'], key);
  assert.equal(calls[0][1].redirect, 'error');
  assert.notEqual(calls[0][1].headers.Authorization, 'Bearer ' + attach.token);
});

test('SPACE expiry reconciliation deletes only due, explicitly owned disposable targets', async () => {
  const deletes = [];
  const expired = {
    sandbox_id: 'sbx_owned',
    status: 'running',
    metadata: {
      commander_managed: 'disposable-v1',
      commander_owner: 'principal:operator',
      commander_request_id: 'create-1',
      commander_expires_at: new Date(NOW - 1000).toISOString(),
    },
  };
  const client = {
    async create() {},
    async lifecycle() {},
    async list() {
      return { data: [
        expired,
          { ...expired, sandbox_id: 'sbx_spoofed' },
        { ...expired, sandbox_id: 'sbx_future', metadata: {
          ...expired.metadata, commander_expires_at: new Date(NOW + 5000).toISOString() } },
        { ...expired, sandbox_id: 'sbx_invalid', metadata: {
          ...expired.metadata, commander_expires_at: 'not-a-time' } },
      ], next_cursor: null };
    },
    async get(sb) {
      return { sandbox_id: sb, status: deletes.some(([x]) => x === sb) ? 'deleted' : 'running' };
    },
    async delete(sb, key) { deletes.push([sb, key]); return { operation_id: 'op_delete' }; },
    async operation() { return { status: 'succeeded' }; },
  };
  const provider = new SpaceSandboxProvider({
    client,
    template: 'seed:0.8.0',
    pollMs: 0,
    maxPolls: 1,
    now: () => NOW,
    verifyOwnership: async ({ sandbox_id, owner_principal, request_id }) =>
      sandbox_id === 'sbx_owned' &&
      owner_principal === 'principal:operator' &&
      request_id === 'create-1',
  });
  const result = await provider.reconcileExpired({ at: new Date(NOW) });
  assert.deepEqual(result, {
    scanned: 4,
    expired: 1,
    ownership_rejected: 1,
    deleted: 1,
    errors: [],
    complete: true,
  });
  assert.equal(deletes[0][0], 'sbx_owned');
  assert.match(deletes[0][1], /^[a-f0-9]{64}$/);
  const next = await provider.reconcileExpired({ at: new Date(NOW) });
  assert.equal(next.deleted, 1, 'retry is idempotent and verifies the same expired sandbox');
  assert.equal(deletes[0][1], deletes[1][1]);
  await assert.rejects(provider.executeCommand(target, {}), TargetPolicyError);
});

test('SPACE expiry reconciliation refuses metadata-only deletion without an ownership verifier', async () => {
  let listCalls = 0;
  let deleteCalls = 0;
  const client = {
    create() {}, get() {}, operation() {}, lifecycle() {},
    async list() {
      listCalls += 1;
      return { data: [], next_cursor: null };
    },
    async delete() {
      deleteCalls += 1;
      return { operation_id: 'op_delete' };
    },
  };
  const provider = new SpaceSandboxProvider({ client, template: 'seed:0.8.0', now: () => NOW });
  await assert.rejects(provider.reconcileExpired(), SpaceRecoveryRequiredError);
  assert.equal(listCalls, 0);
  assert.equal(deleteCalls, 0);
});

test('SPACE expiry reconciliation fails closed on invalid pagination and reports deletion errors', async () => {
  let list = async () => ({ data: [], next_cursor: 'repeat' });
  const client = {
    create() {}, get() {}, operation() {}, lifecycle() {}, delete() {},
    async list(params) { return list(params); },
  };
  const provider = new SpaceSandboxProvider({
    client,
    template: 'seed:0.8.0',
    now: () => NOW,
    verifyOwnership: async ({ sandbox_id }) => sandbox_id === 'sbx_one',
  });
  await assert.rejects(provider.reconcileExpired({ maxPages: 3 }), /cursor did not advance/);
  list = async () => ({ data: [{ sandbox_id: 'sbx_one', status: 'running',
    metadata: { commander_managed: 'disposable-v1', commander_owner: 'user',
      commander_request_id: 'create', commander_expires_at: new Date(NOW - 1000).toISOString() },
  }], next_cursor: null });
  const result = await provider.reconcileExpired({ at: new Date(NOW) });
  assert.equal(result.errors.length, 1);
  assert.equal(result.deleted, 0);
  assert.equal(result.errors[0].sandbox_id, 'sbx_one');
});

test('SPACE fabric command entrypoint remains opt-in and is never a lifecycle capability', async () => {
  const client = { async create() {}, async get() {}, async operation() {},
    async lifecycle() {}, async delete() {} };
  const disabled = new TargetFabric({ providers: [new SpaceSandboxProvider({
    client, template: 'seed:0.8.0',
  })] });
  await assert.rejects(disabled.executeCommand(target, { command: ['true'] }), TargetPolicyError);
  const calls = [];
  const enabled = new TargetFabric({ providers: [new SpaceSandboxProvider({
    client,
    template: 'seed:0.8.0',
    commandExecutor: {
      async execute(actualTarget, request) {
        calls.push([actualTarget, request]);
        return { verified: true, exit_code: 0 };
      },
    },
  })] });
  const request = { command: ['true'], request_id: 'one' };
  assert.deepEqual(await enabled.executeCommand(target, request), { verified: true, exit_code: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], target);
  assert.equal(calls[0][1], request);
});

test('the expiry reconciler is not blocked by command admission', async () => {
  const script = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..', '..', 'scripts', 'space-reconcile.mjs',
  );
  const result = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      COMMANDER_SPACE_TARGETS: '1',
      COMMANDER_SPACE_COMMANDS: '1',
      SPACE_API_URL: 'http://127.0.0.1:8080',
      SPACE_API_TOKEN: 'management-secret-test-token-012345',
      SPACE_TEMPLATE: 'seed:0.8.0',
    },
  });
  assert.equal(result.status, 1);
  // Command admission is a command-path concern. The reconciler must reach the
  // ownership proof instead of failing on a missing command authorizer.
  assert.doesNotMatch(result.stderr, /SPACE_CONFIG_INVALID|policy authorizer/);
  assert.match(result.stderr, /SPACE_RECOVERY_REQUIRED/);
  assert.match(result.stderr, /independent ownership proof/);
});
