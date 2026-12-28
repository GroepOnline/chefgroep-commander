import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import {
  createAppSurface,
  DEVICES_UI_URI,
  WORKSPACE_UI_URI,
} from '../../packages/gateway/src/app-surface.mjs';

const surface = createAppSurface({ bearerToken: 'bridge-test-token' });
const viewUris = { workspace: WORKSPACE_UI_URI, devices: DEVICES_UI_URI };
const protocolVersion = '2026-01-26';
const flush = () => new Promise((resolve) => setImmediate(resolve));
function view(t, name) {
  const html = surface.read(viewUris[name]).contents[0].text;
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const sent = [];
  const timers = new Map();
  const listeners = new Map();
  const elements = new Map();
  const styles = new Map();
  const body = { scrollHeight: 240 };
  let nextTimer = 0;
  const parent = { postMessage: (message) => sent.push(message) };
  const window = {
    parent,
    addEventListener: (event, fn) => listeners.set(event, fn),
    removeEventListener: (event, fn) => {
      if (listeners.get(event) === fn) listeners.delete(event);
    },
  };
  const doc = {
    activeElement: null,
    getElementById: (id) => element(id),
    createElement: (tag) => ({
      tag,
      textContent: '',
      children: [],
      appendChild(child) {
        this.children.push(child);
      },
    }),
    documentElement: {
      dataset: {},
      style: { setProperty: (key, value) => styles.set(key, value) },
    },
    body,
  };
  const element = (id) => {
    if (!elements.has(id)) {
      const attrs = new Map();
      const el = {
        id,
        textContent: '',
        dataset: {},
        hidden: true,
        disabled: true,
        children: [],
        getAttribute: (key) => (attrs.has(key) ? attrs.get(key) : null),
        setAttribute: (key, value) => attrs.set(key, String(value)),
        removeAttribute: (key) => attrs.delete(key),
        focus() {
          doc.activeElement = el;
        },
        appendChild(child) {
          this.children.push(child);
        },
        addEventListener: (event, fn) => listeners.set(`${id}:${event}`, fn),
      };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  vm.runInNewContext(script, {
    window,
    document: doc,
    setTimeout: (fn) => {
      const id = ++nextTimer;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  t.after(() => timers.clear());
  const message = (data, source = parent) => listeners.get('message')?.({ source, data });
  const result = () =>
    message({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: {
        structuredContent:
          name === 'workspace'
            ? {
                device_id: 'chosen-device',
                workspace: {
                  root: '/work/repo',
                  workspace_id: 'ws_test',
                  fingerprint: 'b'.repeat(64),
                  head_sha: 'a'.repeat(40),
                  dirty: false,
                },
              }
            : {
                devices: [
                  { device_id: 'chosen-device', route_eligibility: 'eligible', health: 'unknown' },
                ],
              },
      },
    });
  const initialize = async (hostCapabilities = { serverTools: {} }, hostContext = {}) => {
    message({
      jsonrpc: '2.0',
      id: sent[0].id,
      result: { protocolVersion, hostCapabilities, hostContext },
    });
    await flush();
  };
  return { sent, timers, listeners, element, message, result, initialize, styles, html, body, doc };
}

for (const name of ['workspace', 'devices']) {
  test(`${name}: refresh requires a positively advertised serverTools capability`, async (t) => {
    for (const hostCapabilities of [
      {},
      { serverTools: false },
      { serverTools: true },
      { serverTools: [] },
      { serverTools: null },
    ]) {
      const w = view(t, name);
      await w.initialize(hostCapabilities);
      w.result();
      assert.equal(w.element('refresh').disabled, true);
      await w.listeners.get('refresh:click')();
      assert.equal(
        w.sent.some((item) => item.method === 'tools/call'),
        false
      );
    }
  });

  test(`${name}: malformed error envelopes never resolve initialization as success`, async (t) => {
    for (const fields of [
      { error: null },
      { error: null, result: { protocolVersion, hostCapabilities: { serverTools: {} } } },
    ]) {
      const w = view(t, name);
      w.message({ jsonrpc: '2.0', id: w.sent[0].id, ...fields });
      await flush();
      assert.equal(w.element('refresh').disabled, true);
      assert.equal(
        w.sent.some((item) => item.method === 'ui/notifications/initialized'),
        false
      );
      assert.match(w.element('status').textContent, /conversation/);
      assert.equal(w.timers.size, 0);
    }
  });

  test(`${name}: host requests cannot resolve an app request with the same ID`, async (t) => {
    const w = view(t, name);
    w.message({ jsonrpc: '2.0', id: w.sent[0].id, method: 'unknown/host-request' });
    await flush();
    assert.equal(w.timers.size, 1);
    assert.equal(
      w.sent.some((item) => item.method === 'ui/notifications/initialized'),
      false
    );
    await w.initialize();
    w.result();
    assert.equal(w.element('refresh').disabled, false);
    assert.equal(w.timers.size, 0);
  });

  test(`${name}: teardown cancels initialization and acknowledges the host once`, async (t) => {
    const w = view(t, name);
    const initId = w.sent[0].id;
    w.message({ jsonrpc: '2.0', id: initId, method: 'ui/resource-teardown', params: {} });
    await flush();
    assert.equal(w.timers.size, 0);
    assert.equal(w.listeners.has('message'), false);
    assert.equal(w.listeners.has('pagehide'), false);
    assert.equal(w.element('refresh').disabled, true);
    assert.deepEqual(JSON.parse(JSON.stringify(w.sent.at(-1))), {
      jsonrpc: '2.0',
      id: initId,
      result: {},
    });
    assert.equal(
      w.sent.some((item) => item.method === 'ui/notifications/initialized'),
      false
    );
  });

  test(`${name}: teardown releases an in-flight refresh and ignores late replies`, async (t) => {
    const w = view(t, name);
    await w.initialize();
    w.result();
    w.message({ jsonrpc: '2.0', id: 'foreign', method: 'ui/resource-teardown', params: {} }, {});
    assert.equal(w.listeners.has('message'), true);
    const click = w.listeners.get('refresh:click')();
    const request = w.sent.at(-1);
    assert.equal(request.method, 'tools/call');
    assert.equal(
      request.params.name,
      name === 'workspace' ? 'machine.workspace.inspect' : 'machine.devices'
    );
    assert.equal(w.timers.size, 1);
    w.message({ jsonrpc: '2.0', id: request.id, method: 'ui/resource-teardown', params: {} });
    await click;
    assert.equal(w.timers.size, 0);
    assert.equal(w.element('refresh').disabled, true);
    assert.equal(w.element(name === 'workspace' ? 'workspace' : 'devices-section').hidden, true);
    const count = w.sent.length;
    w.message({ jsonrpc: '2.0', id: request.id, result: {} });
    w.result();
    await flush();
    assert.equal(w.sent.length, count);
  });

  test(`${name}: pagehide cleans pending calls without sending an unsolicited response`, async (t) => {
    const w = view(t, name);
    w.listeners.get('pagehide')();
    await flush();
    assert.equal(w.timers.size, 0);
    assert.equal(w.listeners.has('message'), false);
    assert.equal(w.listeners.has('pagehide'), false);
    assert.equal(w.sent.length, 1);
  });

  test(`${name}: unsupported protocol leaves the conversation fallback usable`, async (t) => {
    const w = view(t, name);
    w.message({
      jsonrpc: '2.0',
      id: w.sent[0].id,
      result: { protocolVersion: '1900-01-01', hostCapabilities: { serverTools: {} } },
    });
    await flush();
    assert.equal(w.element('refresh').disabled, true);
    assert.match(w.element('status').textContent, /conversation/);
    assert.equal(
      w.sent.some((item) => item.method === 'ui/notifications/initialized'),
      false
    );
    assert.equal(w.timers.size, 0);
  });

  test(`${name}: host context changes report the current rendered size only while ready`, async (t) => {
    const w = view(t, name);
    const contextChanged = () =>
      w.message({
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: { safeAreaInsets: { bottom: 34 } },
      });
    contextChanged();
    assert.equal(w.sent.length, 1);
    await w.initialize();
    w.body.scrollHeight = 274;
    const before = w.sent.length;
    contextChanged();
    assert.equal(w.sent.length, before + 1);
    assert.equal(w.sent.at(-1).method, 'ui/notifications/size-changed');
    assert.equal(w.sent.at(-1).params.height, 274);
    w.listeners.get('pagehide')();
    const after = w.sent.length;
    contextChanged();
    assert.equal(w.sent.length, after);
  });

  test(`${name}: valid mobile safe areas update and invalid values are ignored`, async (t) => {
    const w = view(t, name);
    await w.initialize({}, { safeAreaInsets: { top: 24, right: 0, bottom: 34, left: 0 } });
    assert.equal(w.styles.get('--commander-safe-top'), '24px');
    assert.equal(w.styles.get('--commander-safe-bottom'), '34px');
    w.message({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { safeAreaInsets: { top: -1, right: Infinity, bottom: 'url(secret)', left: 12 } },
    });
    assert.equal(w.styles.get('--commander-safe-top'), '24px');
    assert.equal(w.styles.get('--commander-safe-right'), '0px');
    assert.equal(w.styles.get('--commander-safe-bottom'), '34px');
    assert.equal(w.styles.get('--commander-safe-left'), '12px');
    assert.match(w.html, /env\(safe-area-inset-bottom/);
  });

  test(`${name}: assembled HTML has semantic main landmark, shared host tokens, and focus-retaining refresh`, async (t) => {
    const w = view(t, name);
    assert.match(w.html, /<header>[\s\S]*?<\/header>\s*<main>[\s\S]*?id="status"[\s\S]*?<\/main>/);
    assert.match(w.html, /--color-text-secondary/);
    assert.match(w.html, /--color-text-danger/);
    assert.match(w.html, /--color-border-secondary/);
    assert.match(w.html, /--color-ring-primary/);
    assert.match(w.html, /@media \(prefers-reduced-motion: reduce\)/);
    if (name === 'devices') {
      assert.match(w.html, /<table>\s*<caption class="sr-only">Known Commander devices<\/caption>/);
      assert.equal((w.html.match(/<th scope="col">/g) || []).length, 3);
    }

    await w.initialize();
    w.result();
    const refresh = w.element('refresh');
    refresh.focus();
    const click = w.listeners.get('refresh:click')();
    assert.equal(refresh.disabled, false);
    assert.equal(refresh.getAttribute('aria-disabled'), 'true');
    assert.equal(refresh.getAttribute('aria-busy'), 'true');
    assert.equal(w.doc.activeElement, refresh);
    // Duplicate click while busy is ignored.
    await w.listeners.get('refresh:click')();
    assert.equal(w.sent.filter((m) => m.method === 'tools/call').length, 1);

    const request = w.sent.at(-1);
    w.doc.activeElement = null;
    w.message({
      jsonrpc: '2.0',
      id: request.id,
      result: {
        structuredContent:
          name === 'workspace'
            ? {
                device_id: 'chosen-device',
                workspace: {
                  root: '/work/repo',
                  workspace_id: 'ws_test',
                  fingerprint: 'b'.repeat(64),
                  head_sha: 'a'.repeat(40),
                  dirty: false,
                },
              }
            : {
                devices: [
                  { device_id: 'chosen-device', route_eligibility: 'eligible', health: 'unknown' },
                ],
              },
      },
    });
    await click;
    assert.equal(refresh.disabled, false);
    assert.equal(refresh.getAttribute('aria-disabled'), null);
    assert.equal(refresh.getAttribute('aria-busy'), null);
    assert.equal(w.doc.activeElement, refresh);
  });
}

test('workspace: incomplete and malformed refreshes preserve the last valid snapshot as stale', async (t) => {
  const valid = {
    root: '/work/repo',
    workspace_id: 'ws_test',
    fingerprint: 'b'.repeat(64),
    head_sha: 'a'.repeat(40),
    dirty: false,
  };
  const invalid = [
    { ...valid, root: {} },
    { ...valid, dirty: 'false' },
    { ...valid, workspace_id: '' },
    { ...valid, fingerprint: 42 },
    { ...valid, head_sha: '' },
    ...Object.keys(valid).map((missing) =>
      Object.fromEntries(Object.entries(valid).filter(([key]) => key !== missing))
    ),
  ];
  for (const workspace of invalid) {
    const w = view(t, 'workspace');
    await w.initialize();
    w.result();
    const click = w.listeners.get('refresh:click')();
    w.message({
      jsonrpc: '2.0',
      id: w.sent.at(-1).id,
      result: { structuredContent: { device_id: 'chosen-device', workspace } },
    });
    await click;
    assert.match(w.element('status').textContent, /invalid data.*out of date/);
    assert.equal(w.element('root').textContent, '/work/repo');
    assert.equal(w.element('identity').textContent, 'ws_test');
    assert.equal(w.element('commit').textContent, 'a'.repeat(40));
  }
});

test('workspace: the inspector contract permits a null head for a repository without a commit', async (t) => {
  const w = view(t, 'workspace');
  await w.initialize();
  w.message({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: {
      structuredContent: {
        device_id: 'chosen-device',
        workspace: {
          root: '/work/new-repo',
          workspace_id: 'ws_new',
          fingerprint: 'b'.repeat(64),
          head_sha: null,
          dirty: false,
        },
      },
    },
  });
  assert.equal(w.element('workspace').hidden, false);
  assert.equal(w.element('commit').textContent, 'No commit yet');
  assert.equal(w.element('refresh').disabled, false);
});

test('bridge: render failure in onResult clears refreshing status without unhandled rejection and restores controls', async (t) => {
  const bridgeSource = readFileSync(
    new URL('../../packages/gateway/ui/bridge.js', import.meta.url),
    'utf8'
  );
  const sent = [];
  const timers = new Map();
  const listeners = new Map();
  const elements = new Map();
  let nextTimer = 0;
  const parent = { postMessage: (message) => sent.push(message) };
  const window = {
    parent,
    addEventListener: (event, fn) => listeners.set(event, fn),
    removeEventListener: (event, fn) => {
      if (listeners.get(event) === fn) listeners.delete(event);
    },
  };
  const doc = {
    activeElement: null,
    getElementById: (id) => element(id),
    documentElement: { dataset: {}, style: { setProperty: () => {/* empty */} } },
    body: { scrollHeight: 240 },
  };
  const element = (id) => {
    if (!elements.has(id)) {
      const attrs = new Map();
      const el = {
        id,
        textContent: '',
        dataset: {},
        hidden: true,
        disabled: true,
        getAttribute: (key) => (attrs.has(key) ? attrs.get(key) : null),
        setAttribute: (key, value) => attrs.set(key, String(value)),
        removeAttribute: (key) => attrs.delete(key),
        focus() {
          doc.activeElement = el;
        },
        addEventListener: (event, fn) => listeners.set(`${id}:${event}`, fn),
      };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const context = vm.createContext({
    window,
    document: doc,
    setTimeout: (fn) => {
      const id = ++nextTimer;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(bridgeSource, context);
  t.after(() => timers.clear());

  context.createMcpUiBridge({
    appName: 'commander-test',
    messages: {
      loading: 'Loading...',
      cancelled: 'Cancelled',
      refreshing: 'Refreshing...',
      refreshFailed: 'Refresh failed',
      connectFailed: 'Connect failed',
    },
    refreshRequest: () => ({ name: 'machine.devices', arguments: {} }),
    onResult: () => {
      throw new Error('render boom');
    },
  });

  const message = (data) => listeners.get('message')?.({ source: parent, data });
  message({
    jsonrpc: '2.0',
    id: sent[0].id,
    result: { protocolVersion, hostCapabilities: { serverTools: {} }, hostContext: {} },
  });
  await flush();

  const refresh = element('refresh');
  refresh.focus();
  const click = listeners.get('refresh:click')();
  const request = sent.at(-1);
  assert.equal(request.method, 'tools/call');
  doc.activeElement = null;
  message({ jsonrpc: '2.0', id: request.id, result: { structuredContent: { devices: [] } } });

  await click;
  assert.notEqual(element('status').textContent, 'Refreshing...');
  assert.equal(element('status').textContent, 'Refresh failed');
  assert.equal(element('status').dataset.error, 'true');
  assert.equal(refresh.disabled, false);
  assert.equal(refresh.getAttribute('aria-disabled'), null);
  assert.equal(refresh.getAttribute('aria-busy'), null);
  assert.equal(doc.activeElement, refresh);
});
