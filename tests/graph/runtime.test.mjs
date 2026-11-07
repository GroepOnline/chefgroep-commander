import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GRAPH_COST } from '../../packages/graph/src/catalog.js';
import { projectSourceGraph } from '../../packages/graph/src/project.js';
import {
  GraphDenied,
  createGraphRuntime,
  defaultRouteEligibility,
} from '../../packages/graph/src/runtime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('the catalog is mostly serverless and idle walks cost nothing', () => {
  assert.equal(GRAPH_COST.majority_serverless, true);
  assert.equal(GRAPH_COST.serverless_nodes, 6);
  assert.equal(GRAPH_COST.resident_nodes, 1);
  assert.equal(GRAPH_COST.idle_invocation_cost, 0);
  assert.equal(GRAPH_COST.standing_cost_units, 1);
  const gateway = createGraphRuntime({ host: 'gateway' });
  const worker = createGraphRuntime({ host: 'worker' });
  assert.equal(gateway.describe().role, 'combo');
  assert.equal(worker.describe().role, 'serverless');
  assert.equal(gateway.describe().source_graph_authority, false);
  assert.equal(worker.describe().idle_invocation_cost, 0);
});

test('the runtime refuses to own the resident leaf', () => {
  assert.throws(
    () => createGraphRuntime({ host: 'worker', residentHandler() {} }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
  );
  assert.throws(
    () => createGraphRuntime({ host: 'gateway', residentHandler() {} }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
  );
  assert.throws(
    () => createGraphRuntime({ host: 'edge' }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_HOST_REJECTED'
  );
});

test('an effect walk hands off to the requested device and does not invoke it', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  const plan = await runtime.assertEffectHandoff({
    operation: 'machine.run',
    device_id: 'dev-native-gw',
    session_id: 'native-chat',
    pid: 42,
  });
  assert.equal(plan.status, 'handoff');
  assert.equal(plan.leaf, 'commanderd');
  assert.equal(plan.device_id, 'dev-native-gw');
  assert.equal(plan.session_id, 'native-chat');
  assert.equal(plan.resident_invoked, false);
  assert.equal(plan.idle_invocation_cost, 0);
  assert.equal(plan.invocation_cost, 6);
  assert.equal(plan.steps.at(-1).invoked, false);
  assert.equal(plan.steps.at(-1).residency, 'resident');
  assert.equal(
    plan.steps.filter((item) => item.residency === 'serverless').every((item) => item.invoked),
    true
  );
  const other = await runtime.walk({ operation: 'machine.task', device_id: 'dev-other' });
  assert.equal(other.device_id, 'dev-other');
  assert.notEqual(other.audit_sha256, plan.audit_sha256);
});

test('missing and PID-only routes fail with the gateway address codes', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run' }),
    (err) => err.code === 'MISSING_DEVICE_ID' && err.message === 'device_id is required'
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', pid: 9 }),
    (err) =>
      err.code === 'PID_ONLY_ROUTING_FORBIDDEN' && /PID_ONLY_ROUTING_FORBIDDEN/.test(err.message)
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', device_id: '1234' }),
    (err) => err.code === 'INVALID_ADDRESS'
  );
});

test('control walks settle on the serverless spine', async () => {
  const plan = await createGraphRuntime().walk({ operation: 'machine.devices' });
  assert.equal(plan.status, 'settled');
  assert.equal(plan.leaf, null);
  assert.equal(plan.device_id, null);
  assert.equal(plan.invocation_cost, 4);
  assert.equal(
    plan.steps.some((item) => item.id === 'commanderd'),
    false
  );
});

test('command text and alternate routes never enter the walk', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  for (const field of ['command', 'env', 'stdin', 'fallback_device_id', 'secret']) {
    await assert.rejects(
      () => runtime.walk({ operation: 'machine.run', device_id: 'dev-a', [field]: 'true' }),
      (err) => err.code === 'GRAPH_INPUT_REJECTED'
    );
  }
});

test('an ineligible explicit device fails closed and does not hand off', async () => {
  let seen = null;
  const runtime = createGraphRuntime({
    host: 'gateway',
    eligibility(deviceId) {
      seen = deviceId;
      return 'ineligible';
    },
  });
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', device_id: 'dev-blocked' }),
    (err) => err instanceof GraphDenied && err.code === 'DEVICE_INELIGIBLE'
  );
  assert.equal(seen, 'dev-blocked');
  await assert.rejects(
    () => runtime.assertEffectHandoff({ operation: 'machine.run', device_id: 'dev-blocked' }),
    (err) => err.code === 'DEVICE_INELIGIBLE'
  );
});

test('omitted device_id stays MISSING_DEVICE_ID and does not ask eligibility to pick a host', async () => {
  let calls = 0;
  const runtime = createGraphRuntime({
    host: 'worker',
    eligibility() {
      calls += 1;
      return { eligible: true, device_id: 'dev-picked' };
    },
  });
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run' }),
    (err) => err.code === 'MISSING_DEVICE_ID' && err.message === 'device_id is required'
  );
  assert.equal(calls, 0);
  assert.equal(defaultRouteEligibility(''), 'ineligible');
  assert.equal(defaultRouteEligibility('dev-native-gw'), 'eligible');
});

test('a second device id is an unknown field and a substitute verdict cannot reroute', async () => {
  const runtime = createGraphRuntime({
    host: 'gateway',
    eligibility(deviceId) {
      return { eligible: true, device_id: 'dev-other', requested: deviceId };
    },
  });
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-a',
        device_id_2: 'dev-b',
      }),
    (err) => err.code === 'GRAPH_INPUT_REJECTED'
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', device_id: 'dev-a' }),
    (err) => err.code === 'GRAPH_REROUTE_FORBIDDEN'
  );
  const eligible = createGraphRuntime({ host: 'worker' });
  const plan = await eligible.walk({ operation: 'machine.task', device_id: 'dev-a' });
  assert.equal(plan.status, 'handoff');
  assert.equal(plan.device_id, 'dev-a');
  assert.equal(plan.resident_invoked, false);
  assert.equal(plan.steps.find((item) => item.id === 'route').eligible, true);
  assert.equal(plan.steps.find((item) => item.id === 'commanderd').invoked, false);
});

test('the source agent graph is projected as non-executable evidence', () => {
  const document = JSON.parse(
    fs.readFileSync(path.join(root, 'docs/graph/agent-graph.json'), 'utf8')
  );
  const projected = projectSourceGraph(document);
  assert.equal(projected.authority, false);
  assert.equal(projected.executable, false);
  assert.equal(projected.node_count, document.nodes.length);
  assert.throws(
    () => projectSourceGraph({ schema: 'chefgroep.serverless-graph/v1', nodes: [] }),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
});
