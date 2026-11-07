import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GRAPH_COST } from '../../packages/graph/src/catalog.js';
import { projectSourceGraph } from '../../packages/graph/src/project.js';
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
  assert.equal(plan.standing_cost, 1);
  assert.equal(plan.invocation_budget, null);
  assert.equal(plan.steps.at(-1).invocation_cost, 0);
  assert.equal(plan.steps.at(-1).standing_cost, 1);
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
  assert.equal(plan.standing_cost, 0);
  assert.equal(plan.invocation_budget, null);
  assert.equal(plan.idle_invocation_cost, 0);
  assert.equal(
    plan.steps.some((item) => item.id === 'commanderd'),
    false
  );
});

test('a budget of 1 does not accept a full effect walk', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  const input = {
    operation: 'machine.run',
    device_id: 'dev-native-gw',
    session_id: 'native-chat',
    invocation_budget: 1,
  };
  await assert.rejects(
    () => runtime.walk(input),
    (err) => {
      assert.equal(err instanceof GraphDenied, true);
      assert.equal(err.code, 'GRAPH_BUDGET_EXCEEDED');
      assert.equal(err.status, undefined);
      return true;
    }
  );
  await assert.rejects(
    () => runtime.assertEffectHandoff(input),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_BUDGET_EXCEEDED'
  );
});

test('standing resident cost is reported and is not charged against the invocation budget', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  const open = await runtime.walk({ operation: 'machine.run', device_id: 'dev-budget' });
  assert.equal(open.invocation_cost, 6);
  assert.equal(open.standing_cost, 1);
  assert.equal(open.idle_invocation_cost, 0);
  const within = await runtime.assertEffectHandoff({
    operation: 'machine.run',
    device_id: 'dev-budget',
    invocation_budget: open.invocation_cost,
  });
  assert.equal(within.status, 'handoff');
  assert.equal(within.device_id, 'dev-budget');
  assert.equal(within.invocation_cost, 6);
  assert.equal(within.standing_cost, 1);
  assert.equal(within.invocation_budget, 6);
  assert.equal(within.resident_invoked, false);
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-budget',
        invocation_budget: open.invocation_cost - 1,
      }),
    (err) => err.code === 'GRAPH_BUDGET_EXCEEDED' && err.status !== 'handoff'
  );
  const control = await runtime.walk({ operation: 'machine.devices', invocation_budget: 4 });
  assert.equal(control.status, 'settled');
  assert.equal(control.invocation_cost, 4);
  assert.equal(control.standing_cost, 0);
  await assert.rejects(
    () => runtime.walk({ operation: 'graph.describe', invocation_budget: 3 }),
    (err) => err.code === 'GRAPH_BUDGET_EXCEEDED'
  );
});

test('budget denial keeps device, PID, and command-field refusals', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', invocation_budget: 100 }),
    (err) => err.code === 'MISSING_DEVICE_ID'
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', pid: 9, invocation_budget: 1 }),
    (err) => err.code === 'PID_ONLY_ROUTING_FORBIDDEN'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-a',
        command: 'true',
        invocation_budget: 100,
      }),
    (err) => err.code === 'GRAPH_INPUT_REJECTED'
  );
  for (const invocation_budget of [-1, 1.5, '6', Number.NaN, true]) {
    await assert.rejects(
      () => runtime.walk({ operation: 'machine.run', device_id: 'dev-a', invocation_budget }),
      (err) => err.code === 'GRAPH_INPUT_REJECTED' && err.code !== 'GRAPH_BUDGET_EXCEEDED'
    );
  }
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
  const projected = projectSourceGraph(document);
  assert.equal(projected.authority, false);
  assert.equal(projected.executable, false);
  assert.equal(projected.node_count, document.nodes.length);
  assert.throws(
    () => projectSourceGraph({ schema: 'chefgroep.serverless-graph/v1', nodes: [] }),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
});
