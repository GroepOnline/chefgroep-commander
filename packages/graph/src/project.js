import { GraphDenied } from './runtime.js';

const SOURCE_SCHEMA = 'chefgroep.agent-graph/v1';

export function projectSourceGraph(document) {
  if (!document || document.schema !== SOURCE_SCHEMA || !Array.isArray(document.nodes)) {
    throw new GraphDenied('source graph schema is not executable', 'GRAPH_SOURCE_REJECTED');
  }
  return {
    schema: SOURCE_SCHEMA,
    authority: false,
    executable: false,
    input_sha256: typeof document.input_sha256 === 'string' ? document.input_sha256 : null,
    node_count: document.nodes.length,
    operations: [],
  };
}
