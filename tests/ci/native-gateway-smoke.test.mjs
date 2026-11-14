import assert from 'node:assert/strict';
import test from 'node:test';
import {
  requireRpcResult,
  requireRpcError,
  requireToolContent,
} from '../../scripts/ci/native-gateway-smoke.mjs';

const reply = (id, payload, status = 200) => ({
  response: { status },
  json: { jsonrpc: '2.0', id, ...payload },
});

test('native smoke accepts typed execution with structured content', () => {
  const content = { status: 'exited', exit_code: 0, stdout: 'ci-native-ok' };
  assert.deepEqual(requireToolContent(reply(3, {
    result: { isError: false, structuredContent: content },
  }), 3), content);
});

test('native smoke rejects legacy raw-shell with explicit JSON-RPC policy code', () => {
  const error = { code: -32003, message: 'raw shell is forbidden', data: { code: 'POLICY_DENIED' } };
  assert.deepEqual(requireRpcError(reply(30, { error }), 30), error);
  assert.throws(() => requireRpcResult(reply(30, { error }), 30), /JSON-RPC 30 error -32003: raw shell is forbidden/);
});

test('native smoke catches missing results, mismatched IDs and invalid protocol', () => {
  assert.throws(() => requireRpcResult(reply(3, {}), 3), /missing result/);
  assert.throws(() => requireRpcResult(reply(4, { result: {} }), 3), /response ID mismatch/);
  assert.throws(() => requireRpcResult({ response: { status: 200 }, json: { id: 3, result: {} } }, 3), /protocol mismatch/);
  assert.throws(() => requireRpcResult(reply(3, { result: {} }, 503), 3), /HTTP 503/);
});

test('native smoke catches tool-level errors and absent structuredContent', () => {
  assert.throws(() => requireToolContent(reply(3, { result: { isError: true } }), 3), /returned isError/);
  assert.throws(() => requireToolContent(reply(3, { result: { isError: false } }), 3), /missing structuredContent/);
});

test('native smoke rejects malformed JSON-RPC error envelopes', () => {
  assert.throws(() => requireRpcError(reply(30, { result: {}, error: { code: -32003, message: 'denied' } }), 30), /must not have a result/);
  assert.throws(() => requireRpcError(reply(30, { error: { code: 'POLICY_DENIED', message: 'denied' } }), 30), /numeric code/);
  assert.throws(() => requireRpcError(reply(30, { error: { code: -32003 } }), 30), /include a message/);
});
