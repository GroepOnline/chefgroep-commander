import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_SKILLS } from '../../scripts/package-chatgpt-plugin.mjs';
import { listTrackedFiles } from '../../scripts/agent-graph-inputs.mjs';
import { assertNoPersonalHostPaths } from '../../scripts/generate-agent-graph.mjs';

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
  // WCAG 2.2 structural landmarks and semantics regressions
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
  const styleCss = extractTagContent(html, 'style');
  assert.ok(styleCss, 'inline stylesheet present');
  const reducedMotionMatch = styleCss.match(
    /@media\(\s*prefers-reduced-motion:\s*reduce\s*\)\{\s*([^{}]+)\{([^}]*)\}\s*\}/
  );
  assert.ok(reducedMotionMatch, 'prefers-reduced-motion media block with rule body present');
  assert.match(reducedMotionMatch[1], /\*/, 'reduced-motion rule targets all elements');
  const reducedMotionDecls = reducedMotionMatch[2];
  assert.match(
    reducedMotionDecls,
    /\banimation-duration:\s*(?:0(?:\.0+)?m?s|\.01ms)\s*!important|\banimation:\s*none\b/,
    'reduced-motion block disables animations'
  );
  assert.match(
    reducedMotionDecls,
    /\banimation-iteration-count:\s*1\s*!important/,
    'reduced-motion block caps animation iterations'
  );
  assert.match(
    reducedMotionDecls,
    /\btransition-duration:\s*(?:0(?:\.0+)?m?s|\.01ms)\s*!important|\btransition:\s*none\b/,
    'reduced-motion block disables transitions'
  );
  assert.match(
    reducedMotionDecls,
    /\bscroll-behavior:\s*auto\s*!important/,
    'reduced-motion block disables smooth scrolling'
  );
});

function parseHexRgb(hex) {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]) {
  const linear = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(fgRgb, bgRgb) {
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bgRgb);
  const [light, dark] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (light + 0.05) / (dark + 0.05);
}

function compositeOver(fgRgb, bgRgb, alpha) {
  return fgRgb.map((c, i) => Math.round(c * alpha + bgRgb[i] * (1 - alpha)));
}

function extractTagContent(html, tagName) {
  const openTag = `<${tagName}>`;
  const closeTag = `</${tagName}>`;
  const start = html.indexOf(openTag);
  if (start === -1) return null;
  const contentStart = start + openTag.length;
  const end = html.indexOf(closeTag, contentStart);
  return end === -1 ? null : html.slice(contentStart, end);
}

test('interactive viewer CSS tokens meet computed WCAG 2.2 contrast ratios', () => {
  const html = read('docs/graph/agent-graph.html');
  const css = extractTagContent(html, 'style');
  assert.ok(css, 'inline stylesheet present');

  const token = (name) => {
    const m = css.match(new RegExp(`${name}:(#[0-9a-fA-F]{3,6})`));
    assert.ok(m, `CSS token ${name} found`);
    return parseHexRgb(m[1]);
  };
  const bg = token('--bg');
  const panel = token('--panel');
  const line = token('--line');
  const text = token('--text');
  const muted = token('--muted');

  const borderMatch = css.match(/button,input,select\{[^}]*border:1px solid (#[0-9a-fA-F]{3,6})/);
  assert.ok(borderMatch, 'control border color found');
  const controlBorder = parseHexRgb(borderMatch[1]);

  const edgeMatch = css.match(/\.edge\{[^}]*stroke:(#[0-9a-fA-F]{3,6})[^}]*opacity:([0-9.]+)/);
  assert.ok(edgeMatch, 'edge stroke and opacity found');
  const edgeOverBg = compositeOver(parseHexRgb(edgeMatch[1]), bg, Number(edgeMatch[2]));

  const arrowMatch = html.match(/id:'arrow'[\s\S]*?fill:'(#[0-9a-fA-F]{3,6})'/);
  assert.ok(arrowMatch, 'arrow marker fill found');
  const arrowFill = parseHexRgb(arrowMatch[1]);

  const focusRuleMatch = css.match(/([^{}]+:focus-visible[^{}]*)\{([^}]*)\}/);
  assert.ok(focusRuleMatch, 'focus-visible rule found in stylesheet');
  const focusSelectors = focusRuleMatch[1].split(',').map((s) => s.trim());
  for (const requiredSelector of [
    'button:focus-visible',
    'input:focus-visible',
    'select:focus-visible',
    '[role=button]:focus-visible',
    'a:focus-visible',
    '#viewport:focus-visible',
    '[tabindex="-1"]:focus-visible',
  ]) {
    assert.ok(focusSelectors.includes(requiredSelector), `focus-visible covers ${requiredSelector}`);
  }
  const focusOutlineMatch = focusRuleMatch[2].match(/outline:\s*\d+px\s+solid\s+(#[0-9a-fA-F]{3,6})/);
  assert.ok(focusOutlineMatch, 'focus-visible defines solid outline color');
  const focusOutline = parseHexRgb(focusOutlineMatch[1]);

  assert.ok(contrastRatio(text, bg) >= 4.5, 'text on bg >= 4.5:1');
  assert.ok(contrastRatio(text, panel) >= 4.5, 'text on panel >= 4.5:1');
  assert.ok(contrastRatio(muted, bg) >= 4.5, 'muted text on bg >= 4.5:1');
  assert.ok(contrastRatio(muted, panel) >= 4.5, 'muted text on panel >= 4.5:1');
  assert.ok(contrastRatio(line, bg) >= 3.0, 'panel divider on bg >= 3:1');
  assert.ok(contrastRatio(line, panel) >= 3.0, 'panel divider on panel >= 3:1');
  assert.ok(contrastRatio(controlBorder, panel) >= 3.0, 'control border on panel >= 3:1');
  assert.ok(contrastRatio(edgeOverBg, bg) >= 3.0, 'composited edge on bg >= 3:1');
  assert.ok(contrastRatio(arrowFill, bg) >= 3.0, 'arrow marker on bg >= 3:1');
  assert.ok(contrastRatio(focusOutline, bg) >= 3.0, 'focus-visible outline on bg >= 3:1');
  assert.ok(contrastRatio(focusOutline, panel) >= 3.0, 'focus-visible outline on panel >= 3:1');
});

function createViewerDomHarness() {
  const byId = new Map();
  const state = { activeElement: null, focusCalls: [] };

  class StubTextNode {
    constructor(text) {
      this.nodeType = 3;
      this.textContent = String(text);
    }
  }

  class StubElement {
    constructor(tag, id = '') {
      this.tagName = tag.toLowerCase();
      this.id = id;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.childNodes = [];
      this.listeners = new Map();
      this._text = '';
      this.value = '';
      this.selectedOptions = [{ textContent: 'Agent routes' }];
      if (id) byId.set(id, this);
    }
    get textContent() {
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((n) => n.textContent).join('');
    }
    set textContent(val) {
      this.children = [];
      this.childNodes = [];
      this._text = String(val);
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attrs.set(k, str);
      if (k === 'id') {
        this.id = str;
        byId.set(str, this);
      }
    }
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    append(...nodes) {
      for (const node of nodes) {
        if (node?.tagName === '#fragment') {
          this.children.push(...node.children);
          this.childNodes.push(...node.childNodes);
        } else if (typeof node === 'string' || typeof node === 'number') {
          this.childNodes.push(new StubTextNode(node));
        } else if (node instanceof StubTextNode) {
          this.childNodes.push(node);
        } else if (node && typeof node === 'object') {
          this.children.push(node);
          this.childNodes.push(node);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.childNodes = [];
      this._text = '';
      this.append(...nodes);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) ?? []) {
        const syntheticEvent = {
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          target: this,
          ...event,
        };
        fn(syntheticEvent);
      }
    }
    scrollIntoView() {
      this.scrolledIntoView = true;
    }
    focus(opts) {
      state.activeElement = this;
      state.focusCalls.push({ el: this, opts });
    }
    querySelectorAll(selector) {
      const found = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (
            (selector === 'g[data-node]' &&
              child.tagName === 'g' &&
              child.getAttribute('data-node')) ||
            (selector === 'button[data-node]' && child.tagName === 'button' && child.dataset.node)
          ) {
            found.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return found;
    }
  }

  for (const id of [
    'fingerprint',
    'edgeFilters',
    'graphSvg',
    'counts',
    'viewTitle',
    'mode',
    'viewMessage',
    'detail',
    'results',
    'search',
    'depth',
    'depthLabel',
    'clear',
    'reset',
    'zoomIn',
    'zoomOut',
    'zoomReset',
    'viewport',
  ]) {
    byId.set(id, new StubElement('div', id));
  }
  byId.get('detail').setAttribute('tabindex', '-1');

  const document = {
    getElementById: (id) => byId.get(id) ?? null,
    createElement: (tag) => new StubElement(tag),
    createElementNS: (_ns, tag) => new StubElement(tag),
    createTextNode: (text) => new StubTextNode(text),
    createDocumentFragment: () => new StubElement('#fragment'),
  };
  return { document, byId, state };
}

test('interactive viewer restores focus on selection, falls back to #detail, and exposes full names', () => {
  const html = read('docs/graph/agent-graph.html');
  const scriptSource = extractTagContent(html, 'script');
  assert.ok(scriptSource, 'inline script present');

  const maxLenMatch = scriptSource.match(/\bconst labelMaxLen=(\d+)\b/);
  assert.ok(maxLenMatch, 'viewer defines labelMaxLen wrap width');
  const labelMaxLen = Number(maxLenMatch[1]);
  assert.ok(Number.isInteger(labelMaxLen) && labelMaxLen > 1, 'labelMaxLen is a positive integer');

  const { document, byId, state } = createViewerDomHarness();
  const context = { document };
  vm.runInNewContext(scriptSource, context);

  // Verify wrapLabel ignores a leading separator at index 0 instead of emitting a 1-character line.
  assert.equal(typeof context.wrapLabel, 'function', 'viewer exposes wrapLabel helper');
  for (const sep of ['.', '/', '-', ' ']) {
    const leadingSepLabel = `${sep}githubworkflowsconfigurationfile.yml`;
    const wrapped = Array.from(context.wrapLabel(leadingSepLabel));
    assert.deepEqual(
      wrapped,
      [leadingSepLabel.slice(0, labelMaxLen), leadingSepLabel.slice(labelMaxLen)],
      `leading separator ${JSON.stringify(sep)} does not produce a 1-character first line`
    );
    assert.equal(wrapped.join(''), leadingSepLabel);
  }
  assert.deepEqual(
    Array.from(context.wrapLabel('.github/workflows/release.yml')),
    ['.github/workflows/', 'release.yml'],
    'leading separator still wraps at a later in-range separator'
  );

  const svg = byId.get('graphSvg');
  const detail = byId.get('detail');
  const results = byId.get('results');

  // Verify SVG node buttons match WCAG 2.5.3 Label in Name: full wrapped visible text matches aria-label without parentheses.
  const initialNodes = svg.querySelectorAll('g[data-node]');
  assert.ok(initialNodes.length > 0, 'rendered SVG nodes');
  const normalizeWs = (s) => s.replace(/\s+/g, ' ').trim();
  let wrappedCount = 0;
  for (const nodeEl of initialNodes) {
    assert.equal(nodeEl.getAttribute('role'), 'button');
    const id = nodeEl.getAttribute('data-node');
    const record = graph.nodes.find((n) => n.id === id);
    assert.ok(record, id);
    const expectedSub = record.kind + (record.status === 'documented-only' ? ' · declared' : '');
    const ariaLabel = nodeEl.getAttribute('aria-label');
    assert.equal(ariaLabel, `${record.label} ${expectedSub}`, `aria-label matches unparenthesized label + metadata for ${id}`);
    assert.ok(!ariaLabel.includes(`(${expectedSub})`), `aria-label omits added parentheses for ${id}`);
    assert.ok(ariaLabel.includes(record.kind), `aria-label contains kind for ${id}`);
    if (record.status === 'documented-only') {
      assert.ok(ariaLabel.includes('declared'), `aria-label includes declared status for ${id}`);
    }
    const primaryText = nodeEl.children.find(
      (c) => c.tagName === 'text' && c.getAttribute('class') !== 'small'
    );
    assert.ok(primaryText, `node ${id} renders primary <text>`);
    assert.equal(primaryText.textContent, record.label, `primary <text> preserves full label without ellipsis for ${id}`);
    assert.ok(!primaryText.textContent.includes('…'), `primary <text> does not truncate with ellipsis for ${id}`);
    const visibleText = normalizeWs(nodeEl.textContent);
    assert.equal(normalizeWs(ariaLabel), visibleText, `aria-label matches normalized visible DOM text for ${id}`);
    assert.ok(
      normalizeWs(ariaLabel).startsWith(normalizeWs(primaryText.textContent)),
      `aria-label starts with normalized visible label for ${id}`
    );
    const rectEl = nodeEl.children.find((c) => c.tagName === 'rect');
    assert.ok(rectEl, `node ${id} renders card <rect>`);
    const tspans = primaryText.children.filter((c) => c.tagName === 'tspan');
    if (record.label.length > labelMaxLen) {
      wrappedCount += 1;
      assert.ok(tspans.length > 1, `long label ${id} wraps across multiple <tspan> children`);
      assert.equal(
        tspans.map((t) => t.textContent).join(''),
        record.label,
        `<tspan> children concatenate to exact full label for ${id}`
      );
      assert.ok(Number(rectEl.getAttribute('height')) > 47, `wrapped node ${id} expands card height`);
    } else {
      assert.equal(tspans.length, 0, `short label ${id} stays single-line`);
      assert.equal(Number(rectEl.getAttribute('height')), 47, `single-line node ${id} keeps base card height`);
    }
  }
  assert.ok(wrappedCount > 0, 'at least one long label exercised <tspan> wrapping');

  // Selecting an SVG node via keyboard Enter keeps focus on the re-rendered SVG node.
  const targetId = initialNodes[0].getAttribute('data-node');
  initialNodes[0].dispatch('keydown', { key: 'Enter' });
  assert.equal(state.activeElement?.getAttribute('data-node'), targetId);
  assert.equal(state.activeElement?.getAttribute('aria-pressed'), 'true');
  assert.equal(state.focusCalls.at(-1)?.opts?.preventScroll, true);

  // Deselecting the same SVG node moves focus to #detail instead of dropping it.
  state.activeElement.dispatch('click');
  assert.equal(state.activeElement, detail);
  assert.equal(state.focusCalls.at(-1)?.opts?.preventScroll, true);

  // Selecting a #results list button restores focus to that list button after re-render.
  const listButtons = results.querySelectorAll('button[data-node]');
  assert.ok(listButtons.length > 0, 'rendered results list buttons');
  const listNodeId = listButtons[0].dataset.node;
  listButtons[0].dispatch('click');
  assert.equal(state.activeElement?.dataset.node, listNodeId);
  assert.equal(state.focusCalls.at(-1)?.opts?.preventScroll, true);

  // Activating a relation button inside #detail moves focus to #detail.
  const relationsUl = detail.children.find((c) => c.id === 'relations');
  const relationBtn = relationsUl?.children[0]?.children.find((c) => c.tagName === 'button');
  assert.ok(relationBtn, 'detail panel renders a relation button');
  relationBtn.dispatch('click');
  assert.equal(state.activeElement, detail);
  assert.equal(state.focusCalls.at(-1)?.opts?.preventScroll, true);
});

test('tracked skill and convention files contain no hardcoded personal host paths', () => {
  const guardedFiles = listTrackedFiles(root).filter(
    (filePath) =>
      filePath.startsWith('.cursor/skills/') ||
      filePath.startsWith('.compound-engineering/artifacts/solutions/conventions/')
  );
  assert.ok(
    guardedFiles.includes('.cursor/skills/chefgroep-commander-compound-engineering/SKILL.md'),
    'compound engineering SKILL.md is covered by host-path guard'
  );
  assert.ok(
    guardedFiles.includes('.cursor/skills/chefgroep-commander-compound-engineering/LEARNED.md'),
    'compound engineering LEARNED.md is covered by host-path guard'
  );
  assert.ok(
    guardedFiles.includes(
      '.compound-engineering/artifacts/solutions/conventions/product-git-is-nested-repo-fast-forward-origin-main.md'
    ),
    'product-git convention doc is covered by host-path guard'
  );
  for (const filePath of guardedFiles) {
    assert.doesNotThrow(
      () => assertNoPersonalHostPaths(filePath, read(filePath)),
      `no personal host path in ${filePath}`
    );
  }
});

test('host-path validator rejects personal home paths and allows portable references', () => {
  const fixtures = [
    {
      label: 'Linux /home/<user>/',
      content: '---\nname: sample\n---\nrepos:\n  - /home/alice/Code/chefgroep-commander\n',
      expectedLine: 5,
    },
    {
      label: 'macOS /Users/<user>/',
      content: 'line 1\ncheckout: /Users/bob/src/chefgroep-commander\n',
      expectedLine: 2,
    },
    {
      label: 'Windows C:\\Users\\<user>\\',
      content: 'line 1\nline 2\npath: C:\\Users\\carol\\Code\\chefgroep-commander\n',
      expectedLine: 3,
    },
  ];
  for (const fixture of fixtures) {
    assert.throws(
      () => assertNoPersonalHostPaths('.cursor/skills/fixture/SKILL.md', fixture.content),
      (err) => {
        assert.ok(
          err.message.includes(`.cursor/skills/fixture/SKILL.md:${fixture.expectedLine}`),
          `expected path and line number in: ${err.message}`
        );
        return true;
      },
      `rejects ${fixture.label}`
    );
  }
  const portableContent = [
    '---',
    'name: portable-skill',
    '---',
    '- Overview: `~/.agents/skills/compound-engineering-meta/SKILL.md`',
    '- Pi models: `~/.pi/agent/AGENTS.md`',
    '- Checkout root: `git rev-parse --show-toplevel` (see `docs/WORKSPACE.md`)',
  ].join('\n');
  assert.doesNotThrow(
    () => assertNoPersonalHostPaths('.cursor/skills/portable/SKILL.md', portableContent),
    'allows tilde home paths and git rev-parse --show-toplevel'
  );
});
