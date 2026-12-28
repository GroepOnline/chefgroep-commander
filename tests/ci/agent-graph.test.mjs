import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_SKILLS } from '../../scripts/package-chatgpt-plugin.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const graph = JSON.parse(read('docs/graph/agent-graph.json'));
const ids = new Set(graph.nodes.map((n) => n.id));
const edges = (kind) => graph.edges.filter((e) => e.kind === kind);

test('generated graph is reproducible and does not drift from the exact source tree', () => {
  const result = execFileSync(process.execPath, ['scripts/generate-agent-graph.mjs', '--check'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.match(result, /GRAPH_CURRENT/);
});

test('every node and edge has unique IDs and source-anchored references', () => {
  assert.equal(ids.size, graph.nodes.length);
  assert.ok(graph.nodes.length >= 30);
  assert.ok(graph.edges.length >= 30);
  const edgeIds = new Set();
  for (const node of graph.nodes) {
    assert.ok(existsSync(path.join(root, node.source)), node.source);
    assert.doesNotMatch(node.id, /^vendor:/);
    assert.ok(['source-verified', 'documented-only'].includes(node.status));
  }
  for (const edge of graph.edges) {
    assert.ok(ids.has(edge.from), edge.from);
    assert.ok(ids.has(edge.to), edge.to);
    const key = `${edge.from}|${edge.to}|${edge.kind}`;
    assert.ok(!edgeIds.has(key), `duplicate ${key}`);
    edgeIds.add(key);
    assert.ok(edge.evidence.length, key);
    for (const ref of edge.evidence) {
      assert.ok(existsSync(path.join(root, ref.path)), ref.path);
      assert.ok(Number.isInteger(ref.line) && ref.line >= 1);
      assert.ok(ref.line <= read(ref.path).split('\n').length, `${ref.path}:${ref.line}`);
    }
  }
});

test('documented clients never masquerade as live connections and Cursor has concrete config evidence', () => {
  for (const name of ['ChatGPT', 'Cursor', 'Codex', 'Pi', 'Kater', 'ChefApp', 'Claude']) {
    const entry = graph.nodes.find((n) => n.id === `agent:${name}`);
    assert.ok(entry, name);
    assert.equal(entry.status, 'documented-only');
  }
  assert.ok(
    graph.edges.some(
      (e) =>
        e.from === 'agent:Cursor' && e.to === 'surface:cursor-config' && e.kind === 'configured'
    )
  );
  assert.ok(graph.edges.some((e) => e.from === 'surface:cursor-config' && e.to === 'surface:mcp'));
  assert.equal(graph.nodes.filter((n) => n.kind === 'rust').length, 2);
  assert.ok(edges('direct-test-import').length > 10);
  assert.ok(edges('declares-tool').some((e) => e.to === 'tool:machine.run'));
});

test('Devin clients and MCP example remain documented-only and opt-in', () => {
  for (const name of ['Devin Desktop Next', 'Devin Local']) {
    const client = graph.nodes.find((node) => node.id === `agent:${name}`);
    assert.ok(client, name);
    assert.equal(client.source, 'docs/DEVIN.md');
    assert.equal(client.status, 'documented-only');
    assert.ok(
      graph.edges.some(
        (edge) =>
          edge.from === client.id &&
          edge.to === 'surface:mcp' &&
          edge.kind === 'documented-interface' &&
          edge.status === 'documented-only'
      ),
      `${name} MCP interface remains documented-only`
    );
  }

  const example = graph.nodes.find((node) => node.id === 'surface:devin-mcp-example');
  assert.ok(example);
  assert.equal(example.source, '.devin/mcp_config.example.json');
  assert.equal(example.status, 'documented-only');
  const exampleEdges = graph.edges.filter(
    (edge) => edge.from === example.id || edge.to === example.id
  );
  assert.ok(exampleEdges.length > 0);
  assert.ok(
    exampleEdges.every((edge) => ['example-config', 'documented-interface'].includes(edge.kind))
  );
  assert.ok(exampleEdges.every((edge) => edge.status === 'documented-only'));
  assert.ok(
    !graph.edges.some(
      (edge) =>
        (edge.from === example.id || edge.to === example.id) &&
        ['configured', 'configured-endpoint', 'connected', 'starts'].includes(edge.kind)
    )
  );
});

test('portable plugin skills have declared packaging edges without claiming client installation', () => {
  const plugin = graph.nodes.find((node) => node.id === 'surface:portable-plugin');
  assert.ok(plugin);
  assert.equal(plugin.status, 'source-verified');
  assert.equal(plugin.source, 'scripts/package-chatgpt-plugin.mjs');
  for (const name of PLUGIN_SKILLS) {
    const id = `plugin-skill:${name}`;
    const skill = graph.nodes.find((node) => node.id === id);
    assert.ok(skill, name);
    assert.equal(skill.source, `packages/plugin/skills/${name}/SKILL.md`);
    assert.ok(
      graph.edges.some(
        (edge) => edge.from === plugin.id && edge.to === id && edge.kind === 'packages-skill'
      )
    );
    assert.ok(
      !graph.edges.some((edge) => edge.to === id && edge.from.startsWith('agent:')),
      'packaged does not mean installed'
    );
  }
});

test('CI has a source check and a review-only refresh workflow, never writes protected main directly', () => {
  const ci = read('.github/workflows/ci.yml');
  const refresh = read('.github/workflows/graph-refresh.yml');
  assert.match(ci, /node scripts\/generate-agent-graph\.mjs --check/);
  assert.match(refresh, /node scripts\/generate-agent-graph\.mjs\n/);
  assert.match(refresh, /gh pr create/);
  assert.match(refresh, /persist-credentials: false/);
  assert.match(refresh, /cancel-in-progress: false/);
  assert.match(refresh, /gh pr list --repo "\$GH_REPO" --state open --head "\$BRANCH"/);
  assert.match(refresh, /--base main --head/);
  assert.match(refresh, /'\.devin\/mcp_config\.example\.json'/);
  assert.match(refresh, /'docs\/DEVIN\.md'/);
  assert.match(refresh, /'scripts\/agent-graph-inputs\.mjs'/);
  assert.match(refresh, /'scripts\/package-chatgpt-plugin\.mjs'/);
  assert.doesNotMatch(refresh, /git push origin main/);
  assert.doesNotMatch(refresh, /^  pull_request:/m);
  // Trigger keys under 'on:' are workflow events, never declared jobs.
  for (const event of ['push', 'pull_request', 'workflow_dispatch', 'schedule', 'merge_group']) {
    assert.ok(!graph.nodes.some((n) => n.id === `job:ci:${event}`), `job:ci:${event}`);
    assert.ok(!graph.nodes.some((n) => n.id === `job:graph-refresh:${event}`));
  }
  assert.ok(graph.edges.some((e) => e.kind === 'verifies-graph' && e.from === 'job:ci:quality'));
  assert.ok(
    graph.edges.some(
      (e) => e.kind === 'regenerates-graph' && e.from === 'job:graph-refresh:refresh'
    )
  );
});

test('interactive file embeds exactly the same JSON and ships without remote scripts', () => {
  const html = read('docs/graph/agent-graph.html');
  const match = html.match(
    /const data=\/\*BEGIN_GENERATED_GRAPH\*\/([\s\S]*?)\/\*END_GENERATED_GRAPH\*\/;/
  );
  assert.ok(match, 'self-contained build-time data');
  assert.deepEqual(JSON.parse(match[1]), graph);
  assert.doesNotMatch(match[1], /<\/script/i, 'embedded JSON cannot terminate the script');
  assert.doesNotMatch(
    html,
    /JSON\.parse\(document\.getElementById/,
    'do not reinterpret DOM text as executable data'
  );
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  for (const id of ['mode', 'search', 'edgeFilters', 'depth', 'detail', 'zoomIn', 'zoomOut'])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /documented-only/);
  // WCAG 2.2 semantics, structure, focus, and non-text contrast regressions
  assert.match(html, /<a class="skip-link" href="#main-content">/);
  assert.match(html, /<main id="main-content" tabindex="-1">/);
  assert.match(html, /<h2 id="viewTitle">/);
  assert.doesNotMatch(html, /<strong id="viewTitle">/);
  assert.match(html, /<div class="viewport" id="viewport" role="region" tabindex="0"/);
  assert.match(html, /<svg id="graphSvg"[^>]*role="group"/);
  assert.doesNotMatch(html, /<svg id="graphSvg"[^>]*role="img"/);
  assert.match(html, /<label for="depth">[^<]*<\/label><output id="depthLabel"/);
  assert.doesNotMatch(html, /<label for="depth">[^<]*<output id="depthLabel"/);
  assert.match(html, /<div id="detail" tabindex="-1" aria-live="polite">/);
  assert.doesNotMatch(html, /'aria-label':`\$\{n\.label\}, \$\{n\.kind\}`/);
  assert.match(html, /b\.dataset\.node=n\.id/);
  assert.match(html, /focus\(\{preventScroll:true\}\)/);
  assert.match(html, /a:focus-visible,#viewport:focus-visible,\[tabindex="-1"\]:focus-visible/);
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)/);
  assert.match(html, /--line:#5e7896/);
  assert.match(html, /border:1px solid #7f9ec2/);
  assert.match(html, /\.edge\{stroke:#7598bd;[^}]*opacity:\.85/);
  assert.match(html, /fill:'#7598bd'/);
});
