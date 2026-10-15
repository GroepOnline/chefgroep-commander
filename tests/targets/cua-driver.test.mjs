import assert from 'node:assert/strict';
import test from 'node:test';
import { CuaComputerExtension, CuaComputerPolicyError, CuaComputerDriverError
} from '../../packages/computer/src/index.js';

function bridge({ allowed = true, toolError = false } = {}) {
  const calls = [];
  const grants = [];
  const driver = new CuaComputerExtension({
    targetId: 'ephemeral:space:sbx_test1',
    mcpClient: { async callTool(payload) {
      calls.push(payload);
      return toolError ? { isError: true } : { isError: false, content: [{ type: 'text', text: 'ok' }] };
    } },
    authorize: async (grant) => {
      grants.push(grant);
      return allowed;
    },
  });
  return { driver, calls, grants };
}

test('CUA extension denies unapproved tools without reaching MCP', async () => {
  const { driver, calls } = bridge({ allowed: false });
  assert.equal(typeof driver.call, 'undefined', 'raw MCP dispatch must not be public');
  assert.equal(driver.mcpClient, undefined, 'raw driver handle must remain private');
  assert.equal(driver.authorize, undefined, 'policy callback must remain private');
  await assert.rejects(driver.observeWindow({
    target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12,
  }), CuaComputerPolicyError);
  assert.equal(calls.length, 0);
});

test('CUA extension pins target identity and requires window identity', async () => {
  const { driver, calls } = bridge();
  await assert.rejects(driver.observeDesktop({ target_id: 'device:other' }), CuaComputerPolicyError);
  await assert.rejects(driver.click({ target_id: 'ephemeral:space:sbx_test1', pid: 0,
    window_id: 12, element_token: 's0002:1' }), CuaComputerPolicyError);
  assert.equal(calls.length, 0);
});

test('CUA observes only bounded windows and sends structured MCP calls', async () => {
  const { driver, calls, grants } = bridge();
  await driver.observeWindow({
    target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12,
    query: 'Save', max_elements: 20,
  });
  assert.deepEqual(calls[0], {
    name: 'get_window_state',
    arguments: { pid: 101, window_id: 12, query: 'Save', max_elements: 20 },
  });
  assert.equal(grants[0].capability, 'desktop.observe');
  await assert.rejects(driver.observeWindow({
    target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12, max_elements: 10000,
  }), CuaComputerPolicyError);
});

test('CUA requires capture-bound element token and separately grants input', async () => {
  const { driver, calls, grants } = bridge();
  const args = { target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12 };
  await assert.rejects(driver.click({ ...args, element_token: '7' }), CuaComputerPolicyError);
  await driver.click({ ...args, element_token: 's00002a:11' });
  await driver.typeText({ ...args, element_token: 's00002a:12', text: 'hello' });
  assert.deepEqual(calls.map((item) => item.name), ['click', 'type_text']);
  assert.deepEqual(calls[0].arguments.target, { kind: 'window', pid: 101, window_id: 12 });
  assert.equal(calls[0].arguments.delivery_mode, 'background');
  assert.equal('pid' in calls[0].arguments, false);
  assert.deepEqual(calls[1].arguments.target, { kind: 'window', pid: 101, window_id: 12 });
  assert.equal(grants[0].capability, 'desktop.input');
  assert.equal(grants[1].capability, 'desktop.input');
  await assert.rejects(driver.typeText({ ...args, element_token: 's00002a:12', text: 'x'.repeat(1001) }),
    CuaComputerPolicyError);
});

test('CUA propagates typed driver failure without exposing native text', async () => {
  const { driver } = bridge({ toolError: true });
  await assert.rejects(driver.observeDesktop({ target_id: 'ephemeral:space:sbx_test1' }),
    CuaComputerDriverError);
});

test('CUA requires an operator-owned client and explicit authorizer', () => {
  assert.throws(() => new CuaComputerExtension({
    targetId: 'device:local', mcpClient: { callTool() {} },
  }), /policy authorizer/);
  assert.throws(() => new CuaComputerExtension({
    targetId: 'device:local', authorize: async () => true,
  }), /MCP client/);
});
