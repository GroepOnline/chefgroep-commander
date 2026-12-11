import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const protocolVersion = '2026-01-26';
const flush = () => new Promise((resolve) => setImmediate(resolve));
function view(t, name) {
  const html = fs.readFileSync(
    new URL(`../../packages/gateway/ui/${name}.html`, import.meta.url),
    'utf8'
  );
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
  const element = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        textContent: '',
        dataset: {},
        hidden: true,
        disabled: true,
        children: [],
        appendChild(child) {
          this.children.push(child);
        },
        addEventListener: (event, fn) => listeners.set(`${id}:${event}`, fn),
      });
    return elements.get(id);
  };
  vm.runInNewContext(script, {
    window,
    document: {
      getElementById: element,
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
    },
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
  return { sent, timers, listeners, element, message, result, initialize, styles, html, body };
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
