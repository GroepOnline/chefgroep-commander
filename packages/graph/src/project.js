import { SOURCE_CONTROL_STEP_IDS, sourceControlStep } from './catalog.js';
import { GraphDenied } from './runtime.js';

const SOURCE_SCHEMA = 'chefgroep.agent-graph/v1';
const USES = new Set(['route', 'operation']);

function rejectDocument(document) {
  if (!document || document.schema !== SOURCE_SCHEMA || !Array.isArray(document.nodes)) {
    throw new GraphDenied('source graph schema is not executable', 'GRAPH_SOURCE_REJECTED');
  }
  const seen = new Set();
  for (const node of document.nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new GraphDenied('source graph node id is missing', 'GRAPH_SOURCE_REJECTED');
    }
    if (typeof node.id !== 'string' || node.id.length === 0) {
      throw new GraphDenied('source graph node id is missing', 'GRAPH_SOURCE_REJECTED');
    }
    if (seen.has(node.id)) {
      throw new GraphDenied('source graph node id is duplicated', 'GRAPH_SOURCE_REJECTED');
    }
    seen.add(node.id);
  }
  return seen;
}

export function projectSourceGraph(document) {
  const seen = rejectDocument(document);
  const steps = [];
  for (const id of SOURCE_CONTROL_STEP_IDS) {
    if (!seen.has(id)) {
      throw new GraphDenied(
        'allowlisted control step is missing from the source graph',
        'GRAPH_SOURCE_REJECTED'
      );
    }
    const node = document.nodes.find((item) => item.id === id);
    const step = sourceControlStep(id);
    steps.push(
      Object.freeze({
        id: step.id,
        residency: step.residency,
        invocation_cost: step.invocation_cost,
        standing_cost: step.standing_cost,
        effect: step.effect,
        executable: true,
        authority: false,
        kind: typeof node.kind === 'string' ? node.kind : null,
        status: typeof node.status === 'string' ? node.status : null,
      })
    );
  }
  return Object.freeze({
    schema: SOURCE_SCHEMA,
    authority: false,
    executable: false,
    input_sha256: typeof document.input_sha256 === 'string' ? document.input_sha256 : null,
    node_count: document.nodes.length,
    control: Object.freeze({
      executable: true,
      authority: false,
      steps: Object.freeze(steps),
    }),
    remainder: Object.freeze({
      authority: false,
      executable: false,
      node_count: document.nodes.length - steps.length,
    }),
  });
}

export function useSourceNode(projection, nodeId, use) {
  if (!USES.has(use)) {
    throw new GraphDenied(
      'source-graph node use must be route or operation',
      'GRAPH_SOURCE_REJECTED'
    );
  }
  if (
    !projection ||
    projection.schema !== SOURCE_SCHEMA ||
    projection.authority !== false ||
    projection.executable !== false ||
    projection.remainder?.authority !== false ||
    projection.remainder?.executable !== false
  ) {
    throw new GraphDenied('source graph projection is not evidence', 'GRAPH_SOURCE_REJECTED');
  }
  const allowlisted = sourceControlStep(nodeId);
  const projected = projection.control?.steps?.find((item) => item.id === nodeId);
  if (
    !allowlisted ||
    !projected ||
    projected.executable !== true ||
    projected.residency !== 'serverless' ||
    projected.authority !== false ||
    projected.effect !== 'none'
  ) {
    throw new GraphDenied(
      'source-graph node is not an allowlisted control step',
      'GRAPH_SOURCE_NODE_REJECTED'
    );
  }
  return Object.freeze({
    id: allowlisted.id,
    use,
    residency: 'serverless',
    invocation_cost: 1,
    standing_cost: 0,
    effect: 'none',
    executable: true,
    authority: false,
    invoked: true,
  });
}
