import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { requireDeviceAddress } from '../../packages/gateway/src/address.mjs';
import { EFFECT_OPERATIONS } from '../../packages/graph/src/catalog.js';
import { createGraphRuntime } from '../../packages/graph/src/runtime.js';
import { isPidOnlyRoute } from '../../packages/protocol/src/address.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PID_SHAPED_MESSAGE = 'device_id must not be PID-shaped; PID is a local attribute only';
const PID_ONLY_MESSAGE =
  'PID_ONLY_ROUTING_FORBIDDEN: pid is a local attribute; device_id is required';
const MISSING_MESSAGE = 'device_id is required';

function addressFields(params) {
  const input = {};
  for (const key of ['device_id', 'session_id', 'job_id', 'pid']) {
    if (Object.hasOwn(params, key)) input[key] = params[key];
  }
  return input;
}

function gatewayVerdict(params) {
  try {
    const addr = requireDeviceAddress(addressFields(params));
    return { accepted: true, device_id: addr.device_id, code: null, message: null };
  } catch (err) {
    return { accepted: false, device_id: null, code: err.code ?? null, message: err.message };
  }
}

async function graphVerdict(params, operation = 'machine.run', host = 'gateway') {
  try {
    const plan = await createGraphRuntime({ host }).walk({
      operation,
      ...addressFields(params),
    });
    return { accepted: true, device_id: plan.device_id, code: null, message: null };
  } catch (err) {
    return { accepted: false, device_id: null, code: err.code ?? null, message: err.message };
  }
}

const pidShapedDeviceCases = [
  { params: { device_id: '1234' }, code: 'INVALID_ADDRESS', message: PID_SHAPED_MESSAGE },
  { params: { device_id: '0' }, code: 'INVALID_ADDRESS', message: PID_SHAPED_MESSAGE },
  { params: { device_id: '0007' }, code: 'INVALID_ADDRESS', message: PID_SHAPED_MESSAGE },
  { params: { device_id: 'pid:9' }, code: 'INVALID_ADDRESS', message: PID_SHAPED_MESSAGE },
  { params: { device_id: 'PID:42' }, code: 'INVALID_ADDRESS', message: PID_SHAPED_MESSAGE },
  { params: { device_id: ' 1234 ' }, code: 'INVALID_ADDRESS', message: PID_SHAPED_MESSAGE },
  { params: { device_id: ' pid:1' }, code: 'INVALID_ADDRESS', message: PID_SHAPED_MESSAGE },
  {
    params: { device_id: 'pid/9' },
    code: 'INVALID_ADDRESS',
    message: "device_id must not contain '/'",
  },
  {
    params: { device_id: '1234', pid: 9 },
    code: 'INVALID_ADDRESS',
    message: PID_SHAPED_MESSAGE,
  },
  {
    params: { device_id: '1234', pid: 0, session_id: 's1', job_id: 'j1' },
    code: 'INVALID_ADDRESS',
    message: PID_SHAPED_MESSAGE,
  },
  {
    params: { device_id: '1234', session_id: '12', job_id: 'job_ok' },
    code: 'INVALID_ADDRESS',
    message: PID_SHAPED_MESSAGE,
  },
  { params: { device_id: 1234 }, code: 'MISSING_DEVICE_ID', message: MISSING_MESSAGE },
  { params: { device_id: 0 }, code: 'MISSING_DEVICE_ID', message: MISSING_MESSAGE },
  {
    params: { device_id: 1234, pid: 9 },
    code: 'PID_ONLY_ROUTING_FORBIDDEN',
    message: PID_ONLY_MESSAGE,
  },
  {
    params: { device_id: 0, pid: 0 },
    code: 'MISSING_DEVICE_ID',
    message: PID_ONLY_MESSAGE,
  },
];

test('gateway and graph address acceptance agree on a PID-shaped device_id', async () => {
  for (const { params, code, message } of pidShapedDeviceCases) {
    assert.equal(isPidOnlyRoute(params.device_id), true, JSON.stringify(params));
    const gateway = gatewayVerdict(params);
    const graph = await graphVerdict(params);
    const worker = await graphVerdict(params, 'machine.run', 'worker');
    const label = JSON.stringify(params);
    assert.equal(gateway.accepted, false, label);
    assert.equal(graph.accepted, false, label);
    assert.deepEqual(gateway, graph, label);
    assert.deepEqual(worker, graph, label);
    assert.equal(gateway.code, code, label);
    assert.equal(graph.code, code, label);
    assert.equal(gateway.message, message, label);
    assert.equal(graph.message, message, label);
  }

  const gatewayPid = gatewayVerdict({ device_id: '1234' });
  for (const operation of EFFECT_OPERATIONS) {
    const graph = await graphVerdict({ device_id: '1234' }, operation);
    assert.deepEqual(graph, gatewayPid, operation);
  }
});

test('missing device and PID-only messages stay on both gates', async () => {
  const cases = [
    { params: {}, code: 'MISSING_DEVICE_ID', message: MISSING_MESSAGE },
    { params: { pid: 1234 }, code: 'PID_ONLY_ROUTING_FORBIDDEN', message: PID_ONLY_MESSAGE },
    { params: { pid: 9 }, code: 'PID_ONLY_ROUTING_FORBIDDEN', message: PID_ONLY_MESSAGE },
    { params: { device_id: '   ' }, code: 'MISSING_DEVICE_ID', message: MISSING_MESSAGE },
    {
      params: { device_id: 'dev-a', session_id: '123' },
      code: 'INVALID_ADDRESS',
      message: 'session_id must not be PID-shaped; PID is a local attribute only',
    },
  ];
  for (const { params, code, message } of cases) {
    const gateway = gatewayVerdict(params);
    const graph = await graphVerdict(params);
    const label = JSON.stringify(params);
    assert.deepEqual(gateway, graph, label);
    assert.equal(gateway.accepted, false, label);
    assert.equal(gateway.code, code, label);
    assert.equal(gateway.message, message, label);
  }
});

test('a lettered device_id is accepted by both gates without a rewritten id', async () => {
  for (const params of [
    { device_id: 'dev-a', session_id: 's1', job_id: 'j1' },
    { device_id: ' dev-a ' },
  ]) {
    const gateway = gatewayVerdict(params);
    const graph = await graphVerdict(params);
    assert.deepEqual(gateway, graph, JSON.stringify(params));
    assert.equal(gateway.accepted, true);
    assert.equal(gateway.device_id, 'dev-a');
    assert.equal(isPidOnlyRoute(gateway.device_id), false);
  }
  const addr = requireDeviceAddress({ device_id: 'dev-a', session_id: 's1', job_id: 'j1' });
  assert.equal(addr.address, 'dev-a/s1/j1');
});

test('the gateway still mints ses_default and the walk does not', async () => {
  const addr = requireDeviceAddress({ device_id: 'dev-a' });
  assert.equal(addr.session_id, 'ses_default');
  assert.match(addr.job_id, /^job_[0-9a-f]{32}$/);
  assert.equal(addr.address, `dev-a/ses_default/${addr.job_id}`);
  const blankSession = requireDeviceAddress({ device_id: 'dev-a', session_id: '   ', job_id: '' });
  assert.equal(blankSession.session_id, 'ses_default');
  assert.match(blankSession.job_id, /^job_[0-9a-f]{32}$/);

  const plan = await createGraphRuntime({ host: 'gateway' }).walk({
    operation: 'machine.run',
    device_id: 'dev-a',
  });
  assert.equal(plan.session_id, null);
  assert.equal(plan.job_id, null);
  assert.equal(plan.status, 'handoff');
  assert.equal(plan.leaf, 'commanderd');
  assert.equal(plan.resident_invoked, false);
  assert.equal(plan.steps.at(-1).id, 'commanderd');
  assert.equal(plan.steps.at(-1).invoked, false);
});

test('gateway address delegates the segment gate and does not egress', () => {
  const addressSource = fs.readFileSync(
    path.join(root, 'packages/gateway/src/address.mjs'),
    'utf8'
  );
  const runtimeSource = fs.readFileSync(path.join(root, 'packages/graph/src/runtime.js'), 'utf8');
  assert.match(addressSource, /gateEffectAddress/);
  assert.match(addressSource, /ses_default/);
  for (const banned of [
    'isPidOnlyRoute',
    'assertSegment',
    'makeAddress',
    'formatAddress',
    'PID_ONLY_ROUTING_FORBIDDEN',
    'MISSING_DEVICE_ID',
    'commanderd',
    'fetch(',
    'https://',
    'child_process',
  ]) {
    assert.equal(addressSource.includes(banned), false, banned);
  }
  assert.equal(runtimeSource.includes('fetch('), false);
  assert.equal(runtimeSource.includes('https://'), false);
  assert.equal(runtimeSource.includes('child_process'), false);
  assert.match(runtimeSource, /export function gateEffectAddress/);
  assert.match(runtimeSource, /const accepted = gateEffectAddress\(input\)/);
});
