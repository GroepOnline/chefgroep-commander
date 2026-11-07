import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GRAPH_COST, SOURCE_CONTROL_STEP_IDS } from '../../packages/graph/src/catalog.js';
import { projectSourceGraph, useSourceNode } from '../../packages/graph/src/project.js';
import { GraphDenied, createGraphRuntime } from '../../packages/graph/src/runtime.js';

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
  assert.deepEqual(gateway.describe().source_control_steps, [...SOURCE_CONTROL_STEP_IDS]);
  assert.equal(gateway.describe().source_control_steps.includes('module:crates/commanderd'), false);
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

test('the source agent graph stays non-authoritative outside the allowlist', () => {
  const document = JSON.parse(
    fs.readFileSync(path.join(root, 'docs/graph/agent-graph.json'), 'utf8')
  );
  const projected = projectSourceGraph(document);
  assert.equal(projected.authority, false);
  assert.equal(projected.executable, false);
  assert.equal(projected.input_sha256, document.input_sha256);
  assert.equal(projected.node_count, document.nodes.length);
  assert.equal(projected.control.executable, true);
  assert.equal(projected.control.authority, false);
  assert.deepEqual(
    projected.control.steps.map((step) => step.id),
    [...SOURCE_CONTROL_STEP_IDS]
  );
  assert.equal(
    projected.control.steps.every(
      (step) =>
        step.residency === 'serverless' &&
        step.effect === 'none' &&
        step.standing_cost === 0 &&
        step.executable === true &&
        step.authority === false &&
        step.kind === 'module' &&
        step.status === 'source-verified'
    ),
    true
  );
  assert.equal(projected.remainder.authority, false);
  assert.equal(projected.remainder.executable, false);
  assert.equal(
    projected.remainder.node_count,
    document.nodes.length - SOURCE_CONTROL_STEP_IDS.length
  );
  assert.equal(new Set(SOURCE_CONTROL_STEP_IDS).size, SOURCE_CONTROL_STEP_IDS.length);
  for (const id of [
    'module:crates/commanderd',
    'module:packages/gateway',
    'module:packages/ingress',
    'module:packages/ingress-openai-tunnel',
    'module:packages/mcp-cloudflare',
    'module:packages/jobs',
    'module:packages/files',
    'module:packages/targets',
    'module:packages/tasks',
    'module:packages/execution',
    'tool:machine.run',
    'agent:Cursor',
  ]) {
    assert.equal(SOURCE_CONTROL_STEP_IDS.includes(id), false);
  }
  assert.throws(
    () => projectSourceGraph({ schema: 'chefgroep.serverless-graph/v1', nodes: [] }),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
  assert.throws(
    () =>
      projectSourceGraph({
        schema: 'chefgroep.agent-graph/v1',
        nodes: [{ id: 'module:packages/graph' }],
      }),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
  assert.throws(
    () =>
      projectSourceGraph({
        schema: 'chefgroep.agent-graph/v1',
        nodes: SOURCE_CONTROL_STEP_IDS.flatMap((id) => [{ id }, { id }]),
      }),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
});

test('an unknown source-graph node cannot be a route or an operation', async () => {
  const document = JSON.parse(
    fs.readFileSync(path.join(root, 'docs/graph/agent-graph.json'), 'utf8')
  );
  const projected = projectSourceGraph(document);
  const allowed = new Set(projected.control.steps.map((step) => step.id));
  assert.equal(
    document.nodes.every((node) => typeof node.id === 'string' && node.id.includes(':')),
    true
  );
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
      assert.equal(asRoute.device_id, null);
      assert.equal(asRoute.resident_invoked, false);
      assert.equal(asRoute.leaf, null);
      assert.equal(asRoute.steps.find((item) => item.id === node.id).use, 'route');
      const routed = useSourceNode(projected, node.id, 'route');
      const operated = useSourceNode(projected, node.id, 'operation');
      assert.equal(routed.executable, true);
      assert.equal(routed.authority, false);
      assert.equal(routed.residency, 'serverless');
      assert.equal(routed.invoked, true);
      assert.equal(operated.use, 'operation');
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
    await assert.rejects(
      () =>
        runtime.walk({
          operation: 'machine.run',
          device_id: 'dev-source',
          source_route: node.id,
        }),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_SOURCE_NODE_REJECTED'
    );
    assert.throws(
      () => useSourceNode(projected, node.id, 'route'),
      (err) => err instanceof GraphDenied && err.code === 'GRAPH_SOURCE_NODE_REJECTED'
    );
    assert.throws(
      () => useSourceNode(projected, node.id, 'operation'),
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
  assert.equal(plan.status, 'handoff');
  assert.equal(plan.leaf, 'commanderd');
  assert.equal(plan.device_id, 'dev-native-gw');
  assert.equal(plan.source_route, 'module:packages/protocol');
  assert.equal(plan.source_graph_authority, false);
  assert.equal(plan.resident_invoked, false);
  assert.equal(plan.invocation_cost, 7);
  assert.equal(plan.steps.at(-1).id, 'commanderd');
  assert.equal(plan.steps.at(-1).invoked, false);
  assert.equal(plan.steps.find((item) => item.id === 'route').rerouted, false);
  const other = await runtime.walk({
    operation: 'machine.run',
    device_id: 'dev-native-gw',
    source_route: 'module:packages/audit',
  });
  assert.equal(other.device_id, plan.device_id);
  assert.notEqual(other.audit_sha256, plan.audit_sha256);
  await assert.rejects(
    () =>
      runtime.assertEffectHandoff({
        operation: 'module:packages/policy',
      }),
    (err) => err.code === 'GRAPH_HANDOFF_REQUIRED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'module:crates/commanderd',
        device_id: 'dev-native-gw',
      }),
    (err) => err.code === 'GRAPH_SOURCE_NODE_REJECTED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'tool:machine.run',
        device_id: 'dev-native-gw',
      }),
    (err) => err.code === 'GRAPH_SOURCE_NODE_REJECTED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'module:packages/policy',
        device_id: 'dev-native-gw',
      }),
    (err) => err.code === 'GRAPH_SOURCE_NODE_REJECTED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'module:packages/graph',
        command: 'true',
      }),
    (err) => err.code === 'GRAPH_INPUT_REJECTED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        pid: 9,
        source_route: 'module:packages/protocol',
      }),
    (err) => err.code === 'PID_ONLY_ROUTING_FORBIDDEN'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-native-gw',
        source_route: 'module:packages/protocol',
        command: 'true',
      }),
    (err) => err.code === 'GRAPH_INPUT_REJECTED'
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', device_id: 'module:packages/policy' }),
    (err) => err.code === 'INVALID_ADDRESS'
  );
});
