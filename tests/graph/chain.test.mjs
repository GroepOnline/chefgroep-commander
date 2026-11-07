import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createGraphRuntime } from '../../packages/graph/src/runtime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const GENESIS = '0'.repeat(64);
const CLOSED_KEYS = ['decision', 'device_id', 'id', 'operation', 'previous', 'residency'];

test('the first control step matches the independently reproducible ADR vector', async () => {
  const plan = await createGraphRuntime({ host: 'worker' }).walk({ operation: 'graph.plan' });
  assert.equal(
    plan.steps[0].digest,
    '4caa21bfd8de2184dd826ff9dc19d5d5f42d2371d3a11d3f2a4811347ef52f50'
  );
});

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

async function sha256hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function preimageDigest(fields) {
  assert.deepEqual(Object.keys(fields).sort(), CLOSED_KEYS);
  return sha256hex(canonical(fields));
}

test('each step digest depends on the previous digest and the closed audit fields', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  const plan = await runtime.walk({
    operation: 'machine.run',
    device_id: 'dev-chain',
    session_id: 'sess-chain',
  });
  assert.equal(plan.resident_invoked, false);
  assert.equal(plan.device_id, 'dev-chain');
  assert.equal(plan.steps.at(-1).id, 'commanderd');
  assert.equal(plan.steps.at(-1).invoked, false);
  assert.equal(plan.steps.at(-1).residency, 'resident');
  let previous = GENESIS;
  for (const item of plan.steps) {
    assert.equal(item.previous, previous);
    const fields = {
      previous,
      id: item.id,
      residency: item.residency,
      operation: plan.operation,
      device_id: plan.device_id,
      decision: plan.status,
    };
    const digest = await preimageDigest(fields);
    assert.equal(item.digest, digest);
    assert.match(item.digest, /^[0-9a-f]{64}$/);
    const detached = await preimageDigest({ ...fields, previous: 'f'.repeat(64) });
    assert.notEqual(item.digest, detached);
    previous = item.digest;
  }
  assert.equal(plan.chain_head, plan.steps.at(-1).digest);
  const audit = plan.steps.find((item) => item.id === 'audit');
  assert.equal(plan.audit_sha256, audit.digest);
  assert.notEqual(plan.chain_head, plan.audit_sha256);
});

test('principal and capability values do not change the chain', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  const left = await runtime.walk({
    operation: 'graph.plan',
    principal_id: 'alpha',
    capabilities: ['files.read'],
  });
  const right = await runtime.walk({
    operation: 'graph.plan',
    principal_id: 'beta',
    capabilities: ['jobs.write'],
  });
  assert.deepEqual(
    left.steps.map((item) => item.digest),
    right.steps.map((item) => item.digest)
  );
  assert.equal(left.chain_head, right.chain_head);
  assert.equal(
    left.steps.some((item) => item.id === 'commanderd'),
    false
  );
});

test('a different device changes every step digest and command text stays out', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  const left = await runtime.walk({ operation: 'machine.task', device_id: 'dev-left' });
  const right = await runtime.walk({ operation: 'machine.task', device_id: 'dev-right' });
  assert.equal(left.steps.length, right.steps.length);
  for (let index = 0; index < left.steps.length; index += 1) {
    assert.notEqual(left.steps[index].digest, right.steps[index].digest);
  }
  const leaked = ['command', 'env', 'stdin', 'secret', 'fallback_device_id'];
  for (const plan of [left, right]) {
    for (const item of plan.steps) {
      for (const key of leaked) assert.equal(Object.hasOwn(item, key), false);
    }
    for (const key of leaked) assert.equal(Object.hasOwn(plan, key), false);
  }
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.task',
        device_id: 'dev-left',
        command: 'true',
        env: { TOKEN: 'secret' },
        secret: 'secret',
      }),
    (err) => err.code === 'GRAPH_INPUT_REJECTED'
  );
});

test('the worker entry and the walk do not load node:crypto or fetch', () => {
  const worker = fs.readFileSync(path.join(root, 'packages/graph/src/worker.mjs'), 'utf8');
  const runtime = fs.readFileSync(path.join(root, 'packages/graph/src/runtime.js'), 'utf8');
  for (const source of [worker, runtime]) {
    assert.equal(source.includes('node:crypto'), false);
    assert.equal(source.includes('fetch('), false);
    assert.equal(source.includes('https://'), false);
  }
});
