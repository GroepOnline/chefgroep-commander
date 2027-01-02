#!/usr/bin/env node
// Deterministic source-derived graph. No API, secrets, external renderer or LLM required.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { computeInputs, GRAPH_OUTPUTS, listTrackedFiles } from './agent-graph-inputs.mjs';
import { PLUGIN_SKILLS } from './package-chatgpt-plugin.mjs';

export const PERSONAL_HOST_PATH_RE =
  /(?:\/(?:home|Users)\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\[Uu]sers\\[A-Za-z0-9._-]+\\)/;

export function findPersonalHostPaths(text) {
  const violations = [];
  const lines = String(text).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(PERSONAL_HOST_PATH_RE);
    if (match) violations.push({ line: index + 1, match: match[0] });
  }
  return violations;
}

export function assertNoPersonalHostPaths(filePath, text) {
  const violations = findPersonalHostPaths(text);
  if (violations.length > 0) {
    const first = violations[0];
    throw new Error(
      `Personal host path "${first.match}" is not allowed in ${filePath}:${first.line}`
    );
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const tracked = listTrackedFiles(ROOT);
const source = tracked.filter(
  (p) =>
    /^(packages\/[^/]+\/src\/|crates\/[^/]+\/src\/)/.test(p) && /\.(?:js|mjs|cjs|ts|rs)$/.test(p)
);
const tests = tracked.filter((p) => /^tests\/.*\.test\.mjs$/.test(p));
const agentConfigs = tracked.filter((p) => /^\.cursor\/skills\/[^/]+\/SKILL\.md$/.test(p));
const pluginSkills = PLUGIN_SKILLS.map((name) => `packages/plugin/skills/${name}/SKILL.md`);
const inputs = computeInputs(ROOT, tracked);
const fingerprint = crypto.createHash('sha256');
for (const p of inputs)
  fingerprint
    .update(p + '\0')
    .update(read(p))
    .update('\0');
const digest = fingerprint.digest('hex');
const nodes = new Map();
const edges = new Map();
const moduleOf = (p) => {
  const m = p.match(/^(packages|crates)\/([^/]+)\//);
  return m ? `${m[1]}/${m[2]}` : null;
};
function node(id, label, kind, sourcePath, detail = '', status = 'source-verified') {
  const entry = { id, label, kind, source: sourcePath, detail, status };
  if (nodes.has(id) && JSON.stringify(nodes.get(id)) !== JSON.stringify(entry))
    throw new Error(`Conflicting graph node: ${id}`);
  nodes.set(id, entry);
}
function edge(from, to, kind, evidence, line = 1, status = 'source-verified') {
  if (!nodes.has(from) || !nodes.has(to)) throw new Error(`Unresolved edge: ${from} -> ${to}`);
  const key = `${from}\0${to}\0${kind}`;
  const ref = { path: evidence, line };
  if (!edges.has(key)) edges.set(key, { from, to, kind, status, evidence: [] });
  const current = edges.get(key);
  if (!current.evidence.some((x) => x.path === evidence && x.line === line))
    current.evidence.push(ref);
}
function lineno(text, pos) {
  return text.slice(0, pos).split('\n').length;
}
const modules = [...new Set(source.map(moduleOf))].filter(Boolean).sort();
for (const m of modules) {
  const evidence = [
    m + '/README.md',
    m + '/package.json',
    m + '/Cargo.toml',
    ...source.filter((p) => moduleOf(p) === m),
  ].find((p) => tracked.includes(p));
  node(
    `module:${m}`,
    m,
    m.startsWith('crates/') ? 'rust' : 'module',
    evidence,
    'First-party runtime module. Edges mean source imports, not proven live calls.'
  );
}
const packageName = new Map();
for (const p of tracked.filter((f) => /^packages\/[^/]+\/package\.json$/.test(f))) {
  const manifest = JSON.parse(read(p));
  if (manifest.name) packageName.set(manifest.name, moduleOf(p));
}
function resolveSpecifier(origin, spec) {
  if (spec.startsWith('.'))
    return moduleOf(path.posix.normalize(path.posix.join(path.posix.dirname(origin), spec)));
  for (const [pkg, target] of packageName)
    if (spec === pkg || spec.startsWith(pkg + '/')) return target;
  return null;
}
function scanImports(p, text, fromNode, kind = 'imports') {
  const re =
    /(?:\bimport\s*(?:[\s\S]{0,130}?\s+from\s*)?|\bexport\s+(?:\*|\{[^}]*\})\s+from\s*|\brequire\s*\(|\bimport\s*\()\s*['"]([^'"\n]+)['"]/g;
  for (const match of text.matchAll(re)) {
    const target = resolveSpecifier(p, match[1]);
    if (target && nodes.has(`module:${target}`) && fromNode !== `module:${target}`)
      edge(fromNode, `module:${target}`, kind, p, lineno(text, match.index));
  }
}
for (const p of source) scanImports(p, read(p), `module:${moduleOf(p)}`);
for (const p of ['crates/commanderd/Cargo.toml', 'crates/protocol/Cargo.toml']) {
  if (!inputs.includes(p)) continue;
  const text = read(p),
    from = `module:${moduleOf(p)}`;
  const re = /^\s*[\w-]+\s*=\s*\{[^\n]*\bpath\s*=\s*"([^"]+)"/gm;
  for (const match of text.matchAll(re)) {
    const to = moduleOf(
      path.posix.normalize(path.posix.join(path.posix.dirname(p), match[1], 'Cargo.toml'))
    );
    if (nodes.has(`module:${to}`) && from !== `module:${to}`)
      edge(from, `module:${to}`, 'cargo-path', p, lineno(text, match.index));
  }
}
// Documented clients are deliberately not asserted to be connected or executing.
const clients = ['ChatGPT', 'Cursor', 'Codex', 'Pi', 'Kater', 'ChefApp', 'Claude'];
const readme = read('README.md');
for (const client of clients) {
  if (!readme.includes(client)) continue;
  node(
    `agent:${client}`,
    client,
    'agent',
    'README.md',
    'Documented client/harness; documentation does not establish a currently active connection.',
    'documented-only'
  );
}
const devinClients = ['Devin Desktop Next', 'Devin Local'];
const devinDoc = read('docs/DEVIN.md');
for (const client of devinClients) {
  node(
    `agent:${client}`,
    client,
    'agent',
    'docs/DEVIN.md',
    'Documented client; documentation does not establish a currently active connection.',
    'documented-only'
  );
}
node(
  'surface:mcp',
  'MCP HTTP / stdio surface',
  'surface',
  'packages/gateway/src/server.mjs',
  'Transport surface; exact client wiring must be verified separately.'
);
node(
  'surface:cursor-config',
  'Cursor MCP registration',
  'surface',
  '.cursor/mcp.json',
  'Repository-local config, not evidence of successful remote attachment.'
);
node(
  'surface:cursor-env',
  'Cursor cloud environment',
  'surface',
  '.cursor/environment.json',
  'Declared install/start/terminal configuration.'
);
edge('surface:mcp', 'module:packages/gateway', 'entrypoint', 'packages/gateway/src/server.mjs');
node(
  'surface:devin-mcp-example',
  'Devin MCP project example (opt-in)',
  'surface',
  '.devin/mcp_config.example.json',
  'Opt-in project config example; not active configuration or evidence of reachability.',
  'documented-only'
);
if (nodes.has('agent:Cursor')) {
  edge('agent:Cursor', 'surface:cursor-config', 'configured', '.cursor/mcp.json');
  edge('agent:Cursor', 'surface:cursor-env', 'configured', '.cursor/environment.json');
}
edge('surface:cursor-config', 'surface:mcp', 'configured-endpoint', '.cursor/mcp.json');
edge('surface:cursor-env', 'module:packages/gateway', 'starts', '.cursor/environment.json');
for (const client of clients.filter((c) => c !== 'Cursor' && nodes.has(`agent:${c}`)))
  edge(
    `agent:${client}`,
    'surface:mcp',
    'documented-client',
    'README.md',
    readme.split('\n').findIndex((l) => l.includes(client)) + 1,
    'documented-only'
  );
for (const client of devinClients)
  edge(
    `agent:${client}`,
    'surface:mcp',
    'documented-interface',
    'docs/DEVIN.md',
    lineno(devinDoc, devinDoc.indexOf(client)),
    'documented-only'
  );
edge(
  'agent:Devin Local',
  'surface:devin-mcp-example',
  'example-config',
  '.devin/mcp_config.example.json',
  1,
  'documented-only'
);
edge(
  'surface:devin-mcp-example',
  'surface:mcp',
  'documented-interface',
  '.devin/mcp_config.example.json',
  1,
  'documented-only'
);
for (const p of agentConfigs) {
  const name = p.split('/')[2],
    id = `skill:${name}`;
  node(id, name, 'skill', p, 'Tracked Cursor agent skill. Its presence does not prove activation.');
  if (nodes.has('agent:Cursor'))
    edge('agent:Cursor', id, 'available-skill', p, 1, 'configured-only');
  const text = read(p);
  assertNoPersonalHostPaths(p, text);
  for (const m of modules)
    if (text.includes(m)) edge(id, `module:${m}`, 'references', p, lineno(text, text.indexOf(m)));
}
node(
  'surface:portable-plugin',
  'Portable Commander plugin',
  'surface',
  'scripts/package-chatgpt-plugin.mjs',
  'Declared package contents; generation does not establish installation, submission or an authenticated client connection.'
);
edge(
  'surface:portable-plugin',
  'surface:mcp',
  'configured-endpoint',
  'scripts/package-chatgpt-plugin.mjs',
  lineno(
    read('scripts/package-chatgpt-plugin.mjs'),
    read('scripts/package-chatgpt-plugin.mjs').indexOf('mcpServers:')
  )
);
for (const p of pluginSkills) {
  const name = p.split('/')[3],
    id = `plugin-skill:${name}`;
  // Read declared contents even before staging; absent packaged skills are errors.
  read(p);
  node(
    id,
    name,
    'skill',
    p,
    'Curated portable plugin skill; packaging is not client installation or activation.'
  );
  edge(
    'surface:portable-plugin',
    id,
    'packages-skill',
    'scripts/package-chatgpt-plugin.mjs',
    lineno(
      read('scripts/package-chatgpt-plugin.mjs'),
      read('scripts/package-chatgpt-plugin.mjs').indexOf(`'${name}'`)
    )
  );
}
node(
  'config:agents',
  'Repository agent instructions',
  'config',
  'AGENTS.md',
  'Agent instructions are documentation, not runtime control.'
);
for (const client of clients)
  if (nodes.has(`agent:${client}`) && read('AGENTS.md').includes(client))
    edge(
      'config:agents',
      `agent:${client}`,
      'documents',
      'AGENTS.md',
      lineno(read('AGENTS.md'), read('AGENTS.md').indexOf(client)),
      'documented-only'
    );
node(
  'config:overlay',
  'Compound Engineering overlay',
  'config',
  '.compound-engineering/config.yaml',
  'work_engine_mode off: no spawned worker is inferred.'
);
edge(
  'config:agents',
  'config:overlay',
  'references',
  'AGENTS.md',
  lineno(read('AGENTS.md'), read('AGENTS.md').indexOf('.compound-engineering/config.yaml'))
);
const gateway = read('packages/gateway/src/server.mjs');
const toolRe = /\bname\s*:\s*['"](machine\.[\w.]+)['"]/g;
for (const match of gateway.matchAll(toolRe)) {
  const name = match[1],
    id = `tool:${name}`;
  if (!nodes.has(id))
    node(
      id,
      name,
      'tool',
      'packages/gateway/src/server.mjs',
      'Name declared in gateway source, not a live discovery result.'
    );
  edge(
    'module:packages/gateway',
    id,
    'declares-tool',
    'packages/gateway/src/server.mjs',
    lineno(gateway, match.index)
  );
}
node(
  'generator:agent-graph',
  'Source graph generator',
  'generator',
  'scripts/generate-agent-graph.mjs',
  'Deterministic local generation; CI --check compares committed products.'
);
for (const workflowFile of ['.github/workflows/ci.yml', '.github/workflows/graph-refresh.yml']) {
  if (!inputs.includes(workflowFile)) continue;
  const workflowText = read(workflowFile),
    workflowId = `workflow:${path.basename(workflowFile, '.yml')}`;
  node(
    workflowId,
    path.basename(workflowFile, '.yml'),
    'workflow',
    workflowFile,
    'Configured CI workflow; an actual passing run requires GitHub evidence.'
  );
  // Job keys only exist under the top-level 'jobs:' mapping. Without this
  // anchor, two-space event keys under 'on:' (push, pull_request,
  // workflow_dispatch) are misread as declared jobs.
  const jobsIndex = workflowText.search(/^jobs:\s*$/m);
  const jobSection = jobsIndex === -1 ? '' : workflowText.slice(jobsIndex);
  const jobMatches = [...jobSection.matchAll(/^  ([a-z][\w-]+):\s*$/gm)].map((match) => ({
    ...match,
    index: match.index + Math.max(jobsIndex, 0),
  }));
  for (const [index, match] of jobMatches.entries()) {
    const id = `job:${path.basename(workflowFile, '.yml')}:${match[1]}`;
    node(
      id,
      match[1],
      'job',
      workflowFile,
      'Declared workflow job, not proof that a compatible runner exists.'
    );
    edge(workflowId, id, 'declares-job', workflowFile, lineno(workflowText, match.index));
    const jobText = workflowText.slice(
      match.index,
      jobMatches[index + 1]?.index ?? workflowText.length
    );
    if (/generate-agent-graph\.mjs(?:\s|$)/m.test(jobText))
      edge(
        id,
        'generator:agent-graph',
        'regenerates-graph',
        workflowFile,
        lineno(workflowText, match.index)
      );
    if (/generate-agent-graph\.mjs --check/.test(jobText))
      edge(
        id,
        'generator:agent-graph',
        'verifies-graph',
        workflowFile,
        lineno(workflowText, match.index)
      );
  }
}
for (const p of tests) {
  const text = read(p),
    id = `test:${p}`;
  node(
    id,
    p.replace(/^tests\//, ''),
    'test',
    p,
    'Direct-source imports only; no inferred coverage from filename.'
  );
  scanImports(p, text, id, 'direct-test-import');
}
// Never include unpublished endpoint values, tokens, raw source text or machine state.
const graph = {
  schema: 'chefgroep.agent-graph/v1',
  generated_by: 'scripts/generate-agent-graph.mjs',
  input_sha256: digest,
  source_files: source.length,
  test_files: tests.length,
  evidence_policy:
    'Static references only; documented/configured != deployed/healthy; imports != runtime calls.',
  nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
  edges: [...edges.values()]
    .map((e) => ({
      ...e,
      evidence: e.evidence.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line),
    }))
    .sort((a, b) => `${a.from}|${a.to}|${a.kind}`.localeCompare(`${b.from}|${b.to}|${b.kind}`)),
};
const safeJson = JSON.stringify(graph)
  .replace(/</g, '\\u003c')
  .replace(/>/g, '\\u003e')
  .replace(/&/g, '\\u0026');
const escapeDot = (s) => JSON.stringify(s);
const dot = [
  'digraph ChefCommander {',
  '  rankdir=LR;',
  '  graph [overlap=false,splines=true];',
  '  node [shape=box];',
  ...graph.nodes
    .filter((n) => n.kind !== 'test')
    .map((n) => `  ${escapeDot(n.id)} [label=${escapeDot(n.label)},group=${escapeDot(n.kind)}];`),
  ...graph.edges
    .filter((e) => !e.from.startsWith('test:'))
    .map((e) => `  ${escapeDot(e.from)} -> ${escapeDot(e.to)} [label=${escapeDot(e.kind)}];`),
  '}',
  '',
].join('\n');
const graphNodes = graph.nodes.filter((n) => ['module', 'rust'].includes(n.kind));
const moduleEdges = graph.edges.filter(
  (e) => e.from.startsWith('module:') && e.to.startsWith('module:')
);
const mermaidId = (s) => s.replace(/[^a-zA-Z0-9_]/g, '_');
const mermaid = (ns, es) =>
  [
    '```mermaid',
    'flowchart LR',
    ...ns.map((n) => `  ${mermaidId(n.id)}["${n.label}"]`),
    ...es.map((e) => `  ${mermaidId(e.from)} --> ${mermaidId(e.to)}`),
    '```',
  ].join('\n');
const moduleDoc = `# Generated code graph\n\n> Source-generated; edit source, not this file. Run \`node scripts/generate-agent-graph.mjs\`. Fingerprint: \`${digest}\`. Inputs: ${inputs.length} tracked files.\n\nStatic dependencies: ${graphNodes.length} modules and ${moduleEdges.length} typed inter-module edges. Imported modules are compile/source relationships, not live runtime calls. Vendor and generated artifacts are excluded.\n\n${mermaid(graphNodes, moduleEdges)}\n\nThe [previous handwritten code graph](Code-Graph-2026-09-09-Archive) is preserved as a dated reference, not current authority.

See [agent and CI graph](Agent-Graph), [interactive explorer](../docs/graph/agent-graph.html), and [machine-readable JSON](../docs/graph/agent-graph.json). The interactive HTML is self-contained and can be opened as a local file, not as an executable GitHub Markdown preview.\n`;
const agentNodes = graph.nodes.filter(
  (n) =>
    ['agent', 'surface', 'skill', 'config'].includes(n.kind) || n.id === 'module:packages/gateway'
);
const agentSet = new Set(agentNodes.map((n) => n.id));
const agentEdges = graph.edges.filter((e) => agentSet.has(e.from) && agentSet.has(e.to));
const counts = Object.fromEntries(
  [...new Set(graph.nodes.map((n) => n.kind))]
    .sort()
    .map((kind) => [kind, graph.nodes.filter((n) => n.kind === kind).length])
);
const documentedClientCount = [...nodes.values()].filter((entry) => entry.kind === 'agent').length;
const agentDoc = `# Generated agent, tool and CI graph\n\n> Generated from source; do not edit manually. SHA-256 input fingerprint: \`${digest}\`. Source files: ${source.length}. Direct-import test files: ${tests.length}.\n\n## Client and agent entrypoints\n\n${mermaid(agentNodes, agentEdges)}\n\nAll ${documentedClientCount} documented client entries originate from README.md and client documentation. Cursor also has a tracked MCP registration and cloud environment. Other client edges mean **documented clients, not verified connected sessions**. Skills are tracked definitions, not evidence they ran. The overlay explicitly has \`work_engine_mode: off\`.\n\n## Source-derived inventory\n\n${Object.entries(
  counts
)
  .map(([kind, count]) => `- ${kind}: ${count}`)
  .join(
    '\n'
  )}\n\nGraph edges: ${graph.edges.length}. Direct test imports are **not** test pass or coverage claims. Gateway tool nodes represent declared names, not observed live MCP discovery.\n\n## Interactive exploration\n\nOpen [self-contained graph explorer](../docs/graph/agent-graph.html) locally: searchable nodes, client/module/tool/CI/test filters, neighbourhood focus, click-to-inspect evidence and source links, keyboard navigation, and selectable relationship types. [Download graph JSON](../docs/graph/agent-graph.json) and [Graphviz DOT](../docs/graph/agent-graph.dot) for agent tooling. [Module graph](Code-Graph) is generated from the same input.\n\n## Evidence limitations and refresh contract\n\n- No private host telemetry or secrets are consumed. No live fleet or active-agent status is implied.\n- Build step regenerates the graph; CI \`--check\` detects drift without modifying PR files.\n- Daily / on-main CI regeneration opens a review PR when the generated graph is stale; protected main is never written directly. A bot-created PR may need an authorized human or app-triggered CI run under GitHub token restrictions.\n- A failed or queued runner does not count as a passed freshness check.\n`;
const viewer = read('scripts/graph-viewer.template.html').replace('/*__GRAPH_DATA__*/', safeJson);
if (!viewer.includes(digest)) throw new Error('HTML graph embedding failed');
const outputs = new Map([
  ['docs/graph/agent-graph.json', JSON.stringify(graph, null, 2) + '\n'],
  ['docs/graph/agent-graph.dot', dot],
  ['docs/graph/agent-graph.html', viewer],
  ['wiki/Code-Graph.md', moduleDoc],
  ['wiki/Agent-Graph.md', agentDoc],
]);
// The staging contract and this writer must agree on the output set, or
// unguarded outputs could again record drift the hook cannot see.
if ([...outputs.keys()].join('\0') !== GRAPH_OUTPUTS.join('\0'))
  throw new Error('generated graph outputs drifted from the declared staging contract');
const check = process.argv.includes('--check');
if (process.argv.length > 3 || (process.argv.length === 3 && !check))
  throw new Error('Usage: node scripts/generate-agent-graph.mjs [--check]');
let drift = false;
for (const [p, contents] of outputs) {
  const dest = path.join(ROOT, p);
  if (check) {
    if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf8') !== contents) {
      const expected = crypto.createHash('sha256').update(contents).digest('hex');
      console.error(`GRAPH_DRIFT ${p} expected_sha256=${expected} input_sha256=${digest}`);
      drift = true;
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, contents);
  }
}
if (drift) {
  console.error('Run node scripts/generate-agent-graph.mjs and commit all generated outputs.');
  process.exitCode = 1;
} else
  console.log(
    `GRAPH_${check ? 'CURRENT' : 'GENERATED'} inputs=${inputs.length} nodes=${graph.nodes.length} edges=${graph.edges.length} sha256=${digest}`
  );
}
