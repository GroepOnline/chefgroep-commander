import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CuaComputerAmbiguousError,
  CuaComputerDriverError,
  CuaComputerExtension,
  CuaComputerPolicyError,
  CuaComputerTimeoutError,
} from '../../packages/computer/src/index.js';

function bridge({
  allowed = true,
  toolError = false,
  snapshotId = 's00002a',
  elements = ['s00002a:11', 's00002a:12'],
  now = () => 1_000,
  timeoutMs = 5_000,
  maxResultBytes = 8 * 1024 * 1024,
  maxSnapshotAgeMs = 30_000,
  maxConcurrent = 1,
  customResponder = null,
} = {}) {
  const calls = [];
  const grants = [];
  const driver = new CuaComputerExtension({
    targetId: 'ephemeral:space:sbx_test1',
    now,
    timeoutMs,
    maxResultBytes,
    maxSnapshotAgeMs,
    maxConcurrent,
    mcpClient: {
      async callTool(payload, options) {
        calls.push(payload);
        if (customResponder) return customResponder(payload, options);
        if (toolError) return { isError: true };
        if (payload.name === 'get_window_state') {
          return {
            isError: false,
            content: [{ type: 'text', text: 'observed' }],
            structuredContent: {
              ok: true,
              pid: payload.arguments.pid,
              window_id: payload.arguments.window_id,
              snapshot_id: snapshotId,
              elements: elements.map((token) => ({ element_token: token })),
            },
          };
        }
        return {
          isError: false,
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { ok: true, status: 'applied' },
        };
      },
    },
    authorize: async (grant) => {
      grants.push(grant);
      return typeof allowed === 'function' ? allowed(grant) : allowed;
    },
  });
  return { driver, calls, grants };
}

test('CUA extension denies unapproved tools without reaching MCP', async () => {
  const { driver, calls } = bridge({ allowed: false });
  assert.equal(typeof driver.call, 'undefined', 'raw MCP dispatch must not be public');
  assert.equal(driver.mcpClient, undefined, 'raw driver handle must remain private');
  assert.equal(driver.authorize, undefined, 'policy callback must remain private');
  await assert.rejects(
    driver.observeWindow({
      target_id: 'ephemeral:space:sbx_test1',
      pid: 101,
      window_id: 12,
    }),
    CuaComputerPolicyError
  );
  assert.equal(calls.length, 0);
});

test('CUA extension pins target identity and requires window identity', async () => {
  const { driver, calls } = bridge();
  await assert.rejects(
    driver.observeDesktop({ target_id: 'device:other' }),
    CuaComputerPolicyError
  );
  await assert.rejects(
    driver.click({
      target_id: 'ephemeral:space:sbx_test1',
      pid: 0,
      window_id: 12,
      element_token: 's0002:1',
    }),
    CuaComputerPolicyError
  );
  assert.equal(calls.length, 0);
});

test('CUA observes only bounded windows and passes rich target and window context to authorizer', async () => {
  const { driver, calls, grants } = bridge();
  await driver.observeWindow({
    target_id: 'ephemeral:space:sbx_test1',
    pid: 101,
    window_id: 12,
    query: 'Save',
    max_elements: 20,
  });
  assert.deepEqual(calls[0], {
    name: 'get_window_state',
    arguments: { pid: 101, window_id: 12, query: 'Save', max_elements: 20 },
  });
  assert.equal(grants[0].capability, 'desktop.observe');
  assert.equal(grants[0].action, 'observe_window');
  assert.deepEqual(grants[0].window, { pid: 101, window_id: 12 });
  assert.equal(grants[0].pid, 101);
  assert.equal(grants[0].window_id, 12);
  await assert.rejects(
    driver.observeWindow({
      target_id: 'ephemeral:space:sbx_test1',
      pid: 101,
      window_id: 12,
      max_elements: 10000,
    }),
    CuaComputerPolicyError
  );
});

test('CUA requires window-bound observed snapshot, validates element tokens, and prevents duplicate action replay', async () => {
  const { driver, calls, grants } = bridge();
  const args = { target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12 };

  // Rejects input before window has been observed
  await assert.rejects(
    driver.click({ ...args, element_token: 's00002a:11' }),
    CuaComputerPolicyError
  );

  // Observe window to bind snapshot s00002a to pid=101, window_id=12
  await driver.observeWindow(args);

  // Rejects invalid token format, un-observed element index, or mismatched snapshot_id
  await assert.rejects(driver.click({ ...args, element_token: '7' }), CuaComputerPolicyError);
  await assert.rejects(
    driver.click({ ...args, element_token: 's00002a:99' }),
    CuaComputerPolicyError
  );
  await assert.rejects(
    driver.click({ ...args, snapshot_id: 's00009z', element_token: 's00002a:11' }),
    CuaComputerPolicyError
  );

  // Rejects using the bound snapshot on a different window or PID
  await assert.rejects(
    driver.click({
      target_id: 'ephemeral:space:sbx_test1',
      pid: 101,
      window_id: 99,
      element_token: 's00002a:11',
    }),
    CuaComputerPolicyError
  );

  // Valid click and typeText on observed snapshot elements
  await driver.click({ ...args, element_token: 's00002a:11' });
  await driver.typeText({ ...args, element_token: 's00002a:12', text: 'hello' });

  // Rejects repeating the same click on the same snapshot without re-observing
  await assert.rejects(
    driver.click({ ...args, element_token: 's00002a:11' }),
    CuaComputerPolicyError
  );

  assert.deepEqual(
    calls.map((item) => item.name),
    ['get_window_state', 'click', 'type_text']
  );
  assert.deepEqual(calls[1].arguments.target, { kind: 'window', pid: 101, window_id: 12 });
  assert.equal(calls[1].arguments.delivery_mode, 'background');
  assert.equal('pid' in calls[1].arguments, false);
  assert.deepEqual(calls[2].arguments.target, { kind: 'window', pid: 101, window_id: 12 });
  assert.equal(grants[1].capability, 'desktop.input');
  assert.equal(grants[1].snapshot_id, 's00002a');
  assert.equal(grants[1].element_token, 's00002a:11');
  assert.equal(grants[2].capability, 'desktop.input');
  assert.equal(grants[2].text_length, 5);
  assert.equal('text' in grants[2], false, 'raw sensitive text must not be leaked into grant object');

  await assert.rejects(
    driver.typeText({ ...args, element_token: 's00002a:12', text: 'x'.repeat(1001) }),
    CuaComputerPolicyError
  );
  await assert.rejects(
    driver.click({ ...args, element_token: 's00002a:12', x: 10, y: 20 }),
    CuaComputerPolicyError
  );
  await assert.rejects(
    driver.click({ ...args, element_token: 's00002a:12', delivery_mode: 'foreground' }),
    CuaComputerPolicyError
  );
});

test('CUA rejects expired and superseded window snapshots', async () => {
  let clock = 1_000;
  let currentSnap = 's00002a';
  const { driver } = bridge({
    now: () => clock,
    maxSnapshotAgeMs: 5_000,
    customResponder: async (payload) => {
      if (payload.name === 'get_window_state') {
        return {
          isError: false,
          structuredContent: {
            ok: true,
            pid: payload.arguments.pid,
            window_id: payload.arguments.window_id,
            snapshot_id: currentSnap,
            elements: [`${currentSnap}:1`],
          },
        };
      }
      return { isError: false, structuredContent: { ok: true } };
    },
  });
  const args = { target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12 };
  await driver.observeWindow(args);

  // Re-observing with a newer snapshot supersedes the old snapshot
  currentSnap = 's00002b';
  await driver.observeWindow(args);
  await assert.rejects(
    driver.click({ ...args, element_token: 's00002a:1' }),
    CuaComputerPolicyError
  );

  // Advancing clock past maxSnapshotAgeMs expires the active snapshot
  clock += 6_000;
  await assert.rejects(
    driver.click({ ...args, element_token: 's00002b:1' }),
    CuaComputerPolicyError
  );
});

test('CUA bounds timeout, response size, concurrency and validates postconditions', async () => {
  const args = { target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12 };

  // 1. Concurrency bound (maxConcurrent = 1)
  let releaseCall;
  const conc = bridge({
    maxConcurrent: 1,
    customResponder: () =>
      new Promise((resolve) => {
        releaseCall = () =>
          resolve({ isError: false, content: [{ type: 'text', text: 'ok' }] });
      }),
  });
  const first = conc.driver.observeDesktop({ target_id: args.target_id });
  await assert.rejects(
    conc.driver.observeDesktop({ target_id: args.target_id }),
    CuaComputerPolicyError
  );
  releaseCall();
  await first;

  // 2. Timeout bound + snapshot invalidation on timed-out input
  let shouldHang = false;
  const timed = bridge({
    timeoutMs: 30,
    customResponder: async (payload) => {
      if (shouldHang) {
        return new Promise(() => {});
      }
      return {
        isError: false,
        structuredContent: {
          ok: true,
          pid: payload.arguments.pid,
          window_id: payload.arguments.window_id,
          snapshot_id: 's00002a',
          elements: ['s00002a:11', 's00002a:12'],
        },
      };
    },
  });
  await timed.driver.observeWindow(args);
  shouldHang = true;
  await assert.rejects(
    timed.driver.click({ ...args, element_token: 's00002a:11' }),
    (err) => {
      assert.ok(err instanceof CuaComputerTimeoutError);
      assert.equal(err.timeout, true);
      assert.equal(err.ambiguous, true);
      return true;
    }
  );
  shouldHang = false;
  // Snapshot was invalidated by the ambiguous timeout; next action requires re-observe
  await assert.rejects(
    timed.driver.click({ ...args, element_token: 's00002a:12' }),
    CuaComputerPolicyError
  );

  // 3. Response size bound
  const oversized = bridge({
    maxResultBytes: 512,
    customResponder: async () => ({
      isError: false,
      content: [{ type: 'text', text: 'x'.repeat(1024) }],
    }),
  });
  await assert.rejects(
    oversized.driver.observeDesktop({ target_id: args.target_id }),
    CuaComputerDriverError
  );

  // 4. Ambiguous result & verification postcondition failure
  const verifyFail = bridge({
    customResponder: async (payload) => {
      if (payload.name === 'verify_state') {
        return { isError: false, structuredContent: { ok: true, verified: false } };
      }
      return { isError: false, structuredContent: { status: 'ambiguous' } };
    },
  });
  await assert.rejects(
    verifyFail.driver.verifyWindow({ ...args, expect: 'Dialog closed' }),
    CuaComputerDriverError
  );
  await assert.rejects(
    verifyFail.driver.observeDesktop({ target_id: args.target_id }),
    CuaComputerAmbiguousError
  );
});

test('CUA propagates typed driver failure without exposing native text', async () => {
  const { driver } = bridge({ toolError: true });
  await assert.rejects(
    driver.observeDesktop({ target_id: 'ephemeral:space:sbx_test1' }),
    CuaComputerDriverError
  );
});

test('CUA requires an operator-owned client and explicit authorizer', () => {
  assert.throws(
    () =>
      new CuaComputerExtension({
        targetId: 'device:local',
        mcpClient: { callTool() {} },
      }),
    /policy authorizer/
  );
  assert.throws(
    () =>
      new CuaComputerExtension({
        targetId: 'device:local',
        authorize: async () => true,
      }),
    /MCP client/
  );
});
