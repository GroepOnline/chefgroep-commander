export const GRAPH_SCHEMA = 'chefgroep.serverless-graph/v1';

export const GRAPH_HOSTS = Object.freeze(['gateway', 'worker']);

export const EFFECT_OPERATIONS = Object.freeze([
  'machine.run',
  'machine.job',
  'machine.lease',
  'machine.workspace',
  'machine.service',
  'machine.task',
  'machine.screenshot',
]);

export const CONTROL_OPERATIONS = Object.freeze([
  'graph.describe',
  'graph.plan',
  'machine.devices',
]);

/** Catalog ingress kinds; walks name exactly one. These nodes do not open sockets. */
export const GRAPH_INGRESS_KINDS = Object.freeze(['stdio', 'http', 'worker']);

const serverless = (id) =>
  Object.freeze({
    id,
    residency: 'serverless',
    invocation_cost: 1,
    standing_cost: 0,
    effect: 'none',
  });

export const GRAPH_NODES = Object.freeze([
  serverless('ingress_stdio'),
  serverless('ingress_http'),
  serverless('ingress_worker'),
  serverless('identity'),
  serverless('policy'),
  serverless('address'),
  serverless('route'),
  serverless('audit'),
  Object.freeze({
    id: 'commanderd',
    residency: 'resident',
    invocation_cost: 0,
    standing_cost: 1,
    effect: 'device',
  }),
]);

export const GRAPH_EDGES = Object.freeze([
  Object.freeze({ from: 'ingress_stdio', to: 'identity', kind: 'spine' }),
  Object.freeze({ from: 'ingress_http', to: 'identity', kind: 'spine' }),
  Object.freeze({ from: 'ingress_worker', to: 'identity', kind: 'spine' }),
  Object.freeze({ from: 'identity', to: 'policy', kind: 'spine' }),
  Object.freeze({ from: 'policy', to: 'address', kind: 'effect' }),
  Object.freeze({ from: 'address', to: 'route', kind: 'effect' }),
  Object.freeze({ from: 'route', to: 'audit', kind: 'effect' }),
  Object.freeze({ from: 'policy', to: 'audit', kind: 'control' }),
  Object.freeze({ from: 'audit', to: 'commanderd', kind: 'handoff' }),
]);

const serverlessCount = GRAPH_NODES.filter((node) => node.residency === 'serverless').length;
const residentCount = GRAPH_NODES.filter((node) => node.residency === 'resident').length;

export const GRAPH_COST = Object.freeze({
  serverless_nodes: serverlessCount,
  resident_nodes: residentCount,
  majority_serverless: serverlessCount > residentCount,
  idle_invocation_cost: 0,
  standing_cost_units: GRAPH_NODES.reduce((sum, node) => sum + node.standing_cost, 0),
});
