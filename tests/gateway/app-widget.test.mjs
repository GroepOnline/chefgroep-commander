import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import { createAppSurface, WORKSPACE_UI_URI } from '../../packages/gateway/src/app-surface.mjs';

const surface = createAppSurface({ bearerToken: 'widget-test-token' });
const resource = surface.read(WORKSPACE_UI_URI).contents[0];
const html = resource.text;
const scriptStart = html.indexOf('<script>');
const scriptEnd = html.indexOf('</script>', scriptStart + '<script>'.length);
assert.ok(scriptStart >= 0 && scriptEnd > scriptStart, 'workspace.html must contain an inline script block');
const script = html.slice(scriptStart + '<script>'.length, scriptEnd);
function widget(t) {
  const sent = [];
  const timers = new Map();
  const elements = new Map();
  const listeners = new Map();
  const parent = { postMessage: (message) => sent.push(message) };
  const window = {
    parent,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
  };
  const doc = {
    activeElement: null,
    getElementById: (id) => element(id),
  };
  const element = (id) => {
    if (!elements.has(id)) {
      const attrs = new Map();
      const el = {
        id,
        textContent: '',
        dataset: {},
        hidden: id === 'workspace',
        disabled: id === 'refresh',
        getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
        setAttribute: (name, value) => attrs.set(name, String(value)),
        removeAttribute: (name) => attrs.delete(name),
        focus() {
          doc.activeElement = el;
        },
        addEventListener: (name, fn) => listeners.set(`${id}:${name}`, fn),
      };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  vm.runInNewContext(script, {
    window,
    document: doc,
    setTimeout: (fn) => {
      const id = timers.size + 1;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    console,
  });
  t.after(() => timers.clear());
  const message = (data, source = parent) => listeners.get('message')({ source, data });
  const result = (value, source = parent) =>
    message(
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: { structuredContent: value },
      },
      source
    );
  return { sent, timers, element, listeners, parent, message, result, doc };
}
const workspace = {
  device_id: 'dev-ui',
  workspace: {
    root: '<img src=x onerror=alert(1)>',
    workspace_id: 'ws_test',
    head_sha: 'a'.repeat(40),
    dirty: false,
    fingerprint: 'b'.repeat(64),
  },
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('assembled workspace HTML provides main landmark, host CSS tokens, reduced-motion, and empty CSP domains', () => {
  assert.deepEqual(resource._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
  assert.match(html, /<header>[\s\S]*?<\/header>\s*<main>[\s\S]*?id="status"[\s\S]*?id="workspace"[\s\S]*?<\/main>/);
  assert.match(html, /#status\s*\{\s*color:\s*var\(--color-text-secondary,/);
  assert.match(html, /#status\[data-error='true'\]\s*\{\s*color:\s*var\(--color-text-danger,/);
  assert.match(html, /dt\s*\{\s*color:\s*var\(--color-text-secondary,/);
  assert.match(html, /border-top:\s*1px solid var\(--color-border-secondary,/);
  assert.match(html, /outline:\s*3px solid var\(--color-ring-primary,/);
  assert.match(html, /button\[aria-disabled='true'\]/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(html, /summary\s*\{[^}]*min-height:\s*24px;/);
});

test('assembled workspace HTML reflows definition lists to a single column at 360px and below', () => {
  assert.match(
    html,
    /dl\s*\{[^}]*grid-template-columns:\s*minmax\(85px,\s*max-content\)\s+minmax\(0,\s*1fr\);/
  );
  assert.match(html, /dt\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/);
  const narrowBlocks = [...html.matchAll(/@media\s*\(max-width:\s*360px\)\s*\{([\s\S]*?)\n  \}/g)];
  const dlNarrowBlock = narrowBlocks.find(([, body]) => /\bdl\s*\{/.test(body));
  assert.ok(dlNarrowBlock, 'expected @media (max-width: 360px) dl reflow block');
  assert.match(dlNarrowBlock[1], /grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(dlNarrowBlock[1], /gap:\s*2px\s+0;/);
  assert.match(dlNarrowBlock[1], /dt:not\(:first-child\)\s*\{[^}]*margin-top:\s*10px;/);
  assert.doesNotMatch(dlNarrowBlock[1], /64px/);
});

test('widget initializes the standard host bridge and renders only parent results as text', async (t) => {
  const w = widget(t);
  assert.equal(w.sent[0].method, 'ui/initialize');
  w.result(workspace, {});
  assert.equal(w.element('workspace').hidden, true);
  w.message({
    jsonrpc: '2.0',
    id: w.sent[0].id,
    result: { protocolVersion: '2026-01-26', hostCapabilities: { serverTools: {} } },
  });
  await flush();
  assert.equal(w.sent[1].method, 'ui/notifications/initialized');
  w.result(workspace);
  assert.equal(w.element('root').textContent, workspace.workspace.root);
  assert.equal(w.element('dirty').textContent, 'Clean');
  assert.equal(w.element('refresh').disabled, false);
  assert.equal(w.timers.size, 0);
});

test('widget refresh calls only the read-only inspector, retains focus via aria-disabled/aria-busy, and reports failed refresh as stale', async (t) => {
  const w = widget(t);
  w.message({
    jsonrpc: '2.0',
    id: w.sent[0].id,
    result: { protocolVersion: '2026-01-26', hostCapabilities: { serverTools: {} } },
  });
  await flush();
  w.result(workspace);
  const refresh = w.element('refresh');
  refresh.focus();
  assert.equal(w.doc.activeElement, refresh);
  const click = w.listeners.get('refresh:click')();
  const request = w.sent.at(-1);
  assert.equal(request.method, 'tools/call');
  assert.equal(request.params.name, 'machine.workspace.inspect');
  assert.equal(request.params.arguments.root, workspace.workspace.root);
  assert.equal(request.params.arguments.action, undefined);
  assert.equal(refresh.disabled, false);
  assert.equal(refresh.getAttribute('aria-disabled'), 'true');
  assert.equal(refresh.getAttribute('aria-busy'), 'true');
  assert.equal(w.doc.activeElement, refresh);
  // Duplicate click while in-flight is blocked without sending another tools/call.
  await w.listeners.get('refresh:click')();
  assert.equal(w.sent.filter((m) => m.method === 'tools/call').length, 1);
  // Simulate host update moving focus away; completion restores focus to #refresh.
  w.doc.activeElement = null;
  w.message({ jsonrpc: '2.0', id: request.id, error: { message: 'private diagnostic' } });
  await click;
  assert.match(w.element('status').textContent, /out of date/);
  assert.equal(w.element('status').textContent.includes('private diagnostic'), false);
  assert.equal(refresh.disabled, false);
  assert.equal(refresh.getAttribute('aria-disabled'), null);
  assert.equal(refresh.getAttribute('aria-busy'), null);
  assert.equal(w.doc.activeElement, refresh);
  assert.equal(w.timers.size, 0);
});

test('widget initialization deadline leaves a useful conversation fallback', async (t) => {
  const w = widget(t);
  [...w.timers.values()][0]();
  await flush();
  assert.match(w.element('status').textContent, /conversation/);
  assert.equal(w.element('refresh').disabled, true);
});
