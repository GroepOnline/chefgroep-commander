import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GRAPH_COST,
  GRAPH_NODES,
  SOURCE_CONTROL_STEP_IDS,
  evaluateSpine,
} from '../../packages/graph/src/catalog.js';
import { projectSourceGraph, useSourceNode } from '../../packages/graph/src/project.js';
import {
  GraphDenied,
  assertAcceptedSpine,
  assertDeviceUnchanged,
  createGraphRuntime,
} from '../../packages/graph/src/runtime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('the catalog is mostly serverless and idle walks cost nothing', () => {
  assert.deepEqual(GRAPH_COST, evaluateSpine(GRAPH_NODES));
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
    () =>
      createGraphRuntime({
        host: 'worker',
        residentHandler() {
          throw new Error('must not run');
        },
      }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
  );
  assert.throws(
    () =>
      createGraphRuntime({
        host: 'gateway',
        residentHandler() {
          throw new Error('must not run');
        },
      }),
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

test('the source agent graph is projected as non-executable evidence', () => {
  const document = JSON.parse(
    fs.readFileSync(path.join(root, 'docs/graph/agent-graph.json'), 'utf8')
  );
  const projected = projectSourceGraph({ ...document, executable: true, authority: true });
  assert.equal(projected.authority, false);
  assert.equal(projected.executable, false);
  assert.equal(projected.control.authority, false);
  assert.equal(projected.control.executable, true);
  assert.equal(projected.remainder.executable, false);
  assert.equal(projected.remainder.authority, false);
  assert.deepEqual(
    projected.control.steps.map((step) => step.id),
    [...SOURCE_CONTROL_STEP_IDS]
  );
  assert.equal(projected.node_count, document.nodes.length);
  assert.throws(
    () => projectSourceGraph({ schema: 'chefgroep.serverless-graph/v1', nodes: [] }),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
});

test('resident nodes must stay the minority', () => {
  const described = createGraphRuntime({ host: 'gateway' }).describe();
  const resident = described.nodes.filter((node) => node.residency === 'resident');
  const serverless = described.nodes.filter((node) => node.residency === 'serverless');
  assert.ok(resident.length * 2 < described.nodes.length);
  assert.ok(serverless.length > resident.length);
  assert.equal(described.majority_serverless, true);
  assert.equal(described.resident_nodes, resident.length);
  assert.deepEqual(
    resident.map((node) => node.id),
    ['commanderd']
  );
  assert.throws(
    () =>
      assertAcceptedSpine([
        { residency: 'resident', invocation_cost: 0, standing_cost: 1 },
        { residency: 'resident', invocation_cost: 0, standing_cost: 1 },
        { residency: 'serverless', invocation_cost: 1, standing_cost: 0 },
      ]),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_SPINE_REJECTED'
  );
});

test('idle invocation cost must stay 0', async () => {
  const described = createGraphRuntime({ host: 'worker' }).describe();
  const idle = described.nodes.reduce(
    (sum, node) => sum + (node.residency === 'serverless' ? 0 : node.invocation_cost),
    0
  );
  assert.equal(idle, 0);
  assert.equal(described.idle_invocation_cost, 0);
  assert.equal(GRAPH_COST.idle_invocation_cost, idle);
  const plan = await createGraphRuntime().walk({ operation: 'graph.plan' });
  assert.equal(plan.idle_invocation_cost, 0);
  assert.equal(plan.resident_invoked, false);
  assert.throws(
    () =>
      assertAcceptedSpine([
        { residency: 'serverless', invocation_cost: 1, standing_cost: 0 },
        { residency: 'serverless', invocation_cost: 1, standing_cost: 0 },
        { residency: 'resident', invocation_cost: 1, standing_cost: 1 },
      ]),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_SPINE_REJECTED'
  );
});

test('a residentHandler is rejected and never called', () => {
  let calls = 0;
  const handler = () => {
    calls += 1;
  };
  for (const host of ['gateway', 'worker']) {
    assert.throws(
      () => createGraphRuntime({ host, residentHandler: handler }),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
    );
    const hidden = { host };
    Object.defineProperty(hidden, 'residentHandler', { value: handler });
    assert.throws(
      () => createGraphRuntime(hidden),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
    );
    assert.throws(
      () => createGraphRuntime({ host, execute: handler }),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
    );
  }
  assert.equal(calls, 0);
});

test('command text is rejected before a walk can accept it', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  const marker = 'echo arena-spine-marker';
  const hidden = { operation: 'machine.run', device_id: 'dev-a' };
  Object.defineProperty(hidden, 'command', { value: marker, enumerable: false });
  await assert.rejects(
    () => runtime.walk(hidden),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_INPUT_REJECTED'
  );
  const inherited = Object.assign(Object.create({ command: marker }), {
    operation: 'machine.run',
    device_id: 'dev-a',
  });
  await assert.rejects(
    () => runtime.walk(inherited),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_INPUT_REJECTED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-a',
        capabilities: [{ command: marker }],
      }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_INPUT_REJECTED'
  );
  const plan = await runtime.walk({ operation: 'machine.run', device_id: 'dev-a' });
  assert.equal(JSON.stringify(plan).includes(marker), false);
  assert.equal(Object.hasOwn(plan, 'command'), false);
});

test('input validation rejects hidden array fields and never invokes accessors', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  const capabilities = ['files.read'];
  Object.defineProperty(capabilities, 'command', { value: 'never accept command text' });
  await assert.rejects(
    () => runtime.walk({ operation: 'graph.plan', capabilities }),
    (err) => err.code === 'GRAPH_INPUT_REJECTED'
  );
  let calls = 0;
  const input = { operation: 'graph.plan' };
  Object.defineProperty(input, 'principal_id', {
    get() {
      calls += 1;
      return 'operator';
    },
  });
  await assert.rejects(
    () => runtime.walk(input),
    (err) => err.code === 'GRAPH_INPUT_REJECTED'
  );
  assert.equal(calls, 0);
});

test('device_id is never rewritten', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  const deviceId = 'Dev-Exact';
  const plan = await runtime.assertEffectHandoff({
    operation: 'machine.run',
    device_id: deviceId,
    session_id: 'sess-1',
    job_id: 'job-1',
  });
  assert.equal(plan.device_id, deviceId);
  for (const item of plan.steps) {
    if (Object.hasOwn(item, 'device_id')) assert.equal(item.device_id, deviceId);
    if (Object.hasOwn(item, 'rerouted')) assert.equal(item.rerouted, false);
  }
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', device_id: ' dev-a' }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_REROUTE_FORBIDDEN'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-a',
        fallback_device_id: 'dev-b',
      }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_INPUT_REJECTED'
  );
  assert.throws(
    () =>
      assertDeviceUnchanged(
        {
          device_id: 'dev-a',
          steps: [{ id: 'route', device_id: 'dev-b', rerouted: false }],
        },
        'dev-a'
      ),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_REROUTE_FORBIDDEN'
  );
  assert.throws(
    () =>
      assertDeviceUnchanged(
        {
          device_id: 'dev-a',
          steps: [{ id: 'route', device_id: 'dev-a', rerouted: true }],
        },
        'dev-a'
      ),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_REROUTE_FORBIDDEN'
  );
});

test('missing device and PID-only routes keep their address codes', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.screenshot' }),
    (err) => err.code === 'MISSING_DEVICE_ID' && err.message === 'device_id is required'
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.lease', pid: 0 }),
    (err) =>
      err.code === 'PID_ONLY_ROUTING_FORBIDDEN' && /PID_ONLY_ROUTING_FORBIDDEN/.test(err.message)
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.job', pid: 'pid:9' }),
    (err) => err.code === 'PID_ONLY_ROUTING_FORBIDDEN'
  );
});

test('an unknown source-graph node cannot be a route or an operation', async () => {
  const document = JSON.parse(
    fs.readFileSync(path.join(root, 'docs/graph/agent-graph.json'), 'utf8')
  );
  const projected = projectSourceGraph(document);
  const allowed = new Set(projected.control.steps.map((step) => step.id));
  const runtime = createGraphRuntime({ host: 'worker' });
  for (const node of document.nodes) {
    if (allowed.has(node.id)) {
      const asOperation = await runtime.walk({ operation: node.id });
      assert.equal(asOperation.status, 'settled');
      assert.equal(asOperation.leaf, null);
      assert.equal(asOperation.device_id, null);
      assert.equal(asOperation.resident_invoked, false);
      assert.equal(asOperation.source_graph_authority, false);
      assert.equal(asOperation.invocation_cost, 5);
      assert.equal(
        asOperation.steps.some((item) => item.id === 'commanderd'),
        false
      );
      const visited = asOperation.steps.find((item) => item.id === node.id);
      assert.equal(visited.residency, 'serverless');
      assert.equal(visited.invoked, true);
      assert.equal(visited.effect, 'none');
      assert.equal(visited.authority, false);
      assert.equal(visited.use, 'operation');
      const asRoute = await runtime.walk({ operation: 'graph.plan', source_route: node.id });
      assert.equal(asRoute.status, 'settled');
      assert.equal(asRoute.source_route, node.id);
      assert.equal(asRoute.resident_invoked, false);
      assert.equal(asRoute.steps.find((item) => item.id === node.id).use, 'route');
      const routed = useSourceNode(projected, node.id, 'route');
      const operated = useSourceNode(projected, node.id, 'operation');
      assert.equal(routed.authority, false);
      assert.equal(operated.effect, 'none');
      continue;
    }
    await assert.rejects(
      () => runtime.walk({ operation: node.id }),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_SOURCE_NODE_REJECTED'
    );
    await assert.rejects(
      () => runtime.walk({ operation: 'machine.devices', source_route: node.id }),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_SOURCE_NODE_REJECTED'
    );
    assert.throws(
      () => useSourceNode(projected, node.id, 'route'),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_SOURCE_NODE_REJECTED'
    );
  }
  assert.throws(
    () => useSourceNode(projected, 'module:packages/policy', 'device'),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
});

test('an allowlisted source route still hands off the explicit device', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  const plan = await runtime.assertEffectHandoff({
    operation: 'machine.run',
    device_id: 'dev-native-gw',
    session_id: 'native-chat',
    source_route: 'module:packages/protocol',
  });
  assert.equal(plan.device_id, 'dev-native-gw');
  assert.equal(plan.source_route, 'module:packages/protocol');
  assert.equal(plan.source_graph_authority, false);
  assert.equal(plan.resident_invoked, false);
  assert.equal(plan.invocation_cost, 7);
  assert.equal(plan.steps.at(-1).id, 'commanderd');
  assert.equal(plan.steps.at(-1).invoked, false);
  const other = await runtime.walk({
    operation: 'machine.run',
    device_id: 'dev-native-gw',
    source_route: 'module:packages/audit',
  });
  assert.notEqual(other.audit_sha256, plan.audit_sha256);
  await assert.rejects(
    () => runtime.walk({ operation: 'module:crates/commanderd', device_id: 'dev-native-gw' }),
    (err) => err.code === 'GRAPH_SOURCE_NODE_REJECTED'
  );
});
