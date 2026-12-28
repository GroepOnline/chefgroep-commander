import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  createSnapshotController,
  decodeAccount,
  decodeSnapshot,
  SnapshotError,
  trustedAccountUrl,
} from '../../packages/operator-web/src/snapshot.mjs';
import {
  DataPanel,
  DataTable,
  filterRows,
  mountCopyActions,
  operatorView,
  snapshotFacts,
  TABLES,
} from '../../packages/operator-web/src/components.mjs';
import { clearAuthenticatedState } from '../../packages/operator-web/src/app.mjs';
import { renderPage } from '../../packages/operator-web/src/pages.mjs';
import {
  createAppSurface,
  DEVICES_UI_URI,
  WORKSPACE_UI_URI,
} from '../../packages/gateway/src/app-surface.mjs';

function snapshot(overrides = {}) {
  return {
    schema_version: 1,
    observed_at: '2026-09-24T12:00:00.000Z',
    availability: {
      health: 'ready',
      devices: 'ready',
      sessions: 'ready',
      jobs: 'ready',
      audit: 'ready',
    },
    health: {
      ok: true,
      status: 'healthy',
      service: 'gateway',
      device_id: 'device-1',
      auth_required: true,
    },
    devices: [],
    sessions: [],
    jobs: [],
    audit: [],
    ...overrides,
  };
}

test('snapshot decoder rejects unsupported versions and malformed rows', () => {
  assert.throws(() => decodeSnapshot(snapshot({ schema_version: 2 })), SnapshotError);
  assert.throws(
    () =>
      decodeSnapshot(
        snapshot({ devices: [{ device_id: 'a', health: 'healthy', lifecycle: 'active' }] })
      ),
    SnapshotError
  );
  assert.throws(
    () =>
      decodeSnapshot(snapshot({ availability: { ...snapshot().availability, jobs: 'ready-ish' } })),
    SnapshotError
  );
});

test('snapshot controller uses same-origin no-store requests and reports unauthorized without stale data', async () => {
  const states = [];
  const calls = [];
  const controller = createSnapshotController({
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 401 });
    },
    render: (state) => states.push(state),
  });
  await controller.refresh();
  assert.equal(calls[0].url, '/app/api/snapshot');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.redirect, 'error');
  assert.deepEqual(
    states.map(({ kind }) => kind),
    ['loading', 'unauthorized']
  );
  assert.equal(states[1].previous, undefined);
  controller.dispose();
});

test('newer refresh wins when an older response completes last', async () => {
  const pending = [];
  const states = [];
  const controller = createSnapshotController({
    fetch: () => new Promise((resolve) => pending.push(resolve)),
    render: (state) => states.push(state),
  });
  const first = controller.refresh();
  const second = controller.refresh();
  pending[1](Response.json(snapshot({ observed_at: '2026-09-24T12:02:00.000Z' })));
  await second;
  pending[0](Response.json(snapshot({ observed_at: '2026-09-24T12:01:00.000Z' })));
  await first;
  const ready = states.filter(({ kind }) => kind === 'ready');
  assert.equal(ready.length, 1);
  assert.equal(ready[0].snapshot.observed_at, '2026-09-24T12:02:00.000Z');
  controller.dispose();
});

test('failed refresh keeps prior data explicitly stale for rendering', async () => {
  const states = [];
  let call = 0;
  const controller = createSnapshotController({
    fetch: async () =>
      ++call === 1 ? Response.json(snapshot()) : new Response('down', { status: 503 }),
    render: (state) => states.push(state),
  });
  await controller.refresh();
  await controller.refresh();
  const failure = states.at(-1);
  assert.equal(failure.kind, 'error');
  assert.equal(failure.previous.observed_at, '2026-09-24T12:00:00.000Z');
  controller.dispose();
});

test('copy action reports clipboard failure without replacing page content', async () => {
  const message = { textContent: '' };
  const group = {
    querySelector(selector) {
      if (selector === '[data-copy]') return { textContent: 'https://commander.example/mcp' };
      if (selector === '[data-copy-status]') return message;
      return null;
    },
  };
  let listener;
  const button = {
    closest: () => group,
    addEventListener(_name, callback) {
      listener = callback;
    },
    removeEventListener() {},
  };
  const document = {
    defaultView: { navigator: {} },
    querySelectorAll: () => [button],
  };
  const dispose = mountCopyActions(document);
  await listener();
  assert.equal(message.textContent, 'Kopiëren niet toegestaan. Selecteer en kopieer de tekst.');
  dispose();
});

test('unauthorized state clears authenticated identity, CSRF controls, and observation datetime', () => {
  const identity = {
    hidden: false,
    dataset: {},
    children: ['identity', 'csrf'],
    replaceChildren() {
      this.children = [];
    },
  };
  const observed = {
    textContent: '24 sep 2026 14:00:00',
    attributes: new Map([['datetime', '2026-09-24T12:00:00.000Z']]),
    removeAttribute(name) {
      this.attributes.delete(name);
    },
  };
  clearAuthenticatedState(identity, observed);
  assert.deepEqual(identity.children, []);
  assert.equal(identity.hidden, true);
  assert.equal(identity.dataset.state, 'unauthorized');
  assert.equal(observed.attributes.has('datetime'), false);
  assert.equal(observed.textContent, 'Geen actuele waarneming');
});

function account(overrides = {}) {
  return {
    subject: 'operator',
    issuer: 'https://identity.example',
    resource: 'https://commander.example/mcp',
    scopes: ['commander:read'],
    clientId: 'registered-browser',
    expiresAt: '2026-11-07T12:05:00.000Z',
    accountUrl: 'https://identity.example/account',
    connectionsUrl: 'https://identity.example/connections',
    ...overrides,
  };
}

test('table filters combine literal, case-insensitive search with exact source statuses', () => {
  const rows = [
    { device_id: 'Linux-[prod]', health: 'healthy', lifecycle: 'active', route: 'remote' },
    { device_id: 'linux-[prod]-old', health: 'stale', lifecycle: 'active', route: 'remote' },
    { device_id: 'local-test', health: null, lifecycle: 'active', route: 'local' },
  ];
  assert.deepEqual(filterRows('devices', rows, { query: '[PROD] remote', status: 'healthy' }), [
    rows[0],
  ]);
  assert.deepEqual(filterRows('devices', rows, { query: '.*' }), []);
  assert.deepEqual(filterRows('devices', rows, { status: null }), [rows[2]]);
  assert.equal(rows.length, 3);
});

test('overview counts unknown sources as unavailable, including fallback rows', () => {
  const data = snapshot({
    devices: [{ device_id: 'fallback', health: 'healthy' }],
    availability: { ...snapshot().availability, devices: 'unavailable' },
  });
  const facts = snapshotFacts(data);
  assert.equal(facts.find((fact) => fact.name === 'devices').value, null);
  assert.equal(facts.find((fact) => fact.name === 'jobs').value, 0);
  assert.match(facts[0].detail, /niet beschikbaar/);
});

test('navigation accepts known views and keeps old or hostile hashes on overview', () => {
  assert.equal(operatorView('#devices'), 'devices');
  assert.equal(operatorView('#access'), 'access');
  for (const hash of ['', '#health', '#constructor', '#<script>', '#jobs?execute=true']) {
    assert.equal(operatorView(hash), 'overview');
  }
});

test('account decoder rejects credentials, unknown fields and foreign identity links', () => {
  assert.deepEqual(decodeAccount(account()), account());
  for (const patch of [
    { access_token: 'must-never-reach-html' },
    { scopes: 'commander:read' },
    { issuer: 'http://identity.example' },
    { resource: 'https://user:secret@commander.example/mcp' },
    { accountUrl: 'javascript:alert(1)' },
    { connectionsUrl: 'https://other.example/connections' },
    { expiresAt: 'tomorrow' },
  ])
    assert.throws(() => decodeAccount(account(patch)), SnapshotError);
  assert.equal(
    trustedAccountUrl('https://identity.example:443/account', 'https://identity.example'),
    'https://identity.example/account'
  );
  assert.equal(
    trustedAccountUrl('https://user:secret@identity.example/account', 'https://identity.example'),
    null
  );
});

test('session metadata follows each snapshot refresh without exposing tokens or accepting redirects', async () => {
  const calls = [];
  let metadataRead = 0;
  const states = [];
  const controller = createSnapshotController({
    includeAccount: true,
    expectedSubject: 'operator',
    sessionBinding: 'page-session-fixture',
    render: (state) => states.push(state),
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url === '/app/api/snapshot') return Response.json(snapshot());
      metadataRead++;
      return Response.json(account({ expiresAt: `2026-11-07T12:0${metadataRead}:00.000Z` }));
    },
  });
  await controller.refresh();
  await controller.refresh();
  assert.deepEqual(
    calls.map((call) => call.url),
    ['/app/api/snapshot', '/app/api/session', '/app/api/snapshot', '/app/api/session']
  );
  assert.equal(states.at(-1).account.expiresAt, '2026-11-07T12:02:00.000Z');
  for (const { options } of calls) {
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, {
      Accept: 'application/json',
      'X-Commander-Session': 'page-session-fixture',
    });
  }
  controller.dispose();
});

test('revoked or changed account identity clears the snapshot and requires a new page', async () => {
  for (const denied of [
    new Response(null, { status: 403 }),
    Response.json(account({ subject: 'other-operator' })),
  ]) {
    let reads = 0;
    const states = [];
    const controller = createSnapshotController({
      includeAccount: true,
      expectedSubject: 'operator',
      render: (state) => states.push(state),
      fetch: async (url) => {
        reads++;
        return url.endsWith('/snapshot') ? Response.json(snapshot()) : denied;
      },
    });
    await controller.refresh();
    assert.equal(states.at(-1).kind, 'unauthorized');
    assert.equal(states.at(-1).previous, undefined);
    assert.equal(states.at(-1).snapshot, undefined);
    await controller.refresh();
    assert.equal(reads, 2, 'new cookie cannot revive stale identity/CSRF controls in this page');
    controller.dispose();
  }
});

test('account metadata failures preserve the authenticated snapshot without old account details', async () => {
  for (const response of [
    new Response(null, { status: 503 }),
    Response.json(account({ subject: 'x'.repeat(70_000) })),
  ]) {
    const states = [];
    const controller = createSnapshotController({
      includeAccount: true,
      render: (state) => states.push(state),
      fetch: async (url) => (url.endsWith('/snapshot') ? Response.json(snapshot()) : response),
    });
    await controller.refresh();
    assert.equal(states.at(-1).kind, 'ready');
    assert.equal(states.at(-1).snapshot.health.device_id, 'device-1');
    assert.equal(states.at(-1).account, null);
    assert.equal(states.at(-1).accountUnavailable, true);
    controller.dispose();
  }
});

test('the account read deadline preserves the newly validated snapshot without stale account details', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  const states = [];
  let snapshots = 0;
  const controller = createSnapshotController({
    includeAccount: true,
    render: (state) => states.push(state),
    fetch: async (url, { signal }) => {
      if (url.endsWith('/snapshot'))
        return Response.json(snapshot({ observed_at: `2026-09-24T12:0${++snapshots}:00.000Z` }));
      if (snapshots === 1) return Response.json(account());
      started.resolve();
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      );
    },
  });
  t.after(() => controller.dispose());
  await controller.refresh();
  assert.equal(states.at(-1).account.subject, 'operator');
  const refreshing = controller.refresh();
  await started.promise;
  t.mock.timers.tick(10_000);
  await refreshing;
  assert.equal(states.at(-1).kind, 'ready');
  assert.equal(states.at(-1).snapshot.observed_at, '2026-09-24T12:02:00.000Z');
  assert.equal(states.at(-1).account, null);
  assert.equal(states.at(-1).accountUnavailable, true);
});

test('the snapshot deadline still fails without publishing an observation or reading account data', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const states = [];
  const calls = [];
  const controller = createSnapshotController({
    includeAccount: true,
    render: (state) => states.push(state),
    fetch: (url, { signal }) => {
      calls.push(url);
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      );
    },
  });
  t.after(() => controller.dispose());
  const refreshing = controller.refresh();
  t.mock.timers.tick(10_000);
  await refreshing;
  assert.deepEqual(
    states.map(({ kind }) => kind),
    ['loading', 'error']
  );
  assert.equal(states.at(-1).previous, null);
  assert.equal(states.at(-1).snapshot, undefined);
  assert.deepEqual(calls, ['/app/api/snapshot']);
});

test('supersession after the account deadline cannot publish the older snapshot', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  const states = [];
  let snapshots = 0;
  const controller = createSnapshotController({
    includeAccount: true,
    render: (state) => states.push(state),
    fetch: async (url, { signal }) => {
      if (url.endsWith('/snapshot'))
        return Response.json(snapshot({ observed_at: `2026-09-24T12:0${++snapshots}:00.000Z` }));
      if (snapshots > 1) return Response.json(account());
      started.resolve();
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      );
    },
  });
  t.after(() => controller.dispose());
  const first = controller.refresh();
  await started.promise;
  t.mock.timers.tick(10_000);
  // Replace the generation before the aborted metadata promise can continue.
  const second = controller.refresh();
  await Promise.all([first, second]);
  assert.deepEqual(
    states.map(({ kind }) => kind),
    ['loading', 'loading', 'ready']
  );
  assert.equal(states.at(-1).snapshot.observed_at, '2026-09-24T12:02:00.000Z');
  assert.equal(states.at(-1).account.subject, 'operator');
});

test('disposal after the account deadline cannot publish authenticated data', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  const states = [];
  const controller = createSnapshotController({
    includeAccount: true,
    render: (state) => states.push(state),
    fetch: async (url, { signal }) => {
      if (url.endsWith('/snapshot')) return Response.json(snapshot());
      started.resolve();
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      );
    },
  });
  const refreshing = controller.refresh();
  await started.promise;
  t.mock.timers.tick(10_000);
  controller.dispose();
  await refreshing;
  await controller.refresh();
  assert.deepEqual(
    states.map(({ kind }) => kind),
    ['loading']
  );
});

for (const reason of ['401', '403', 'identity change']) {
  test(`account ${reason} remains unauthorized after the refresh deadline`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    const states = [];
    let calls = 0;
    const controller = createSnapshotController({
      includeAccount: true,
      expectedSubject: 'operator',
      render: (state) => states.push(state),
      fetch: async (url) => {
        calls++;
        if (url.endsWith('/snapshot')) return Response.json(snapshot());
        started.resolve();
        // Model a response already queued when the deadline abort occurs.
        return response.promise;
      },
    });
    t.after(() => controller.dispose());
    const refreshing = controller.refresh();
    await started.promise;
    t.mock.timers.tick(10_000);
    response.resolve(
      reason === 'identity change'
        ? Response.json(account({ subject: 'another-operator' }))
        : new Response(null, { status: Number(reason) })
    );
    await refreshing;
    assert.equal(states.at(-1).kind, 'unauthorized');
    assert.equal(states.at(-1).snapshot, undefined);
    await controller.refresh();
    assert.equal(calls, 2, 'the deadline cannot revive a revoked page identity');
  });
}

test('late session metadata cannot overwrite the newer refresh', async () => {
  const pending = [];
  const states = [];
  const controller = createSnapshotController({
    includeAccount: true,
    render: (state) => states.push(state),
    fetch: async (url) =>
      url.endsWith('/snapshot')
        ? Response.json(snapshot())
        : new Promise((resolve) => pending.push(resolve)),
  });
  const first = controller.refresh();
  await new Promise(setImmediate);
  const second = controller.refresh();
  await new Promise(setImmediate);
  pending[1](Response.json(account({ expiresAt: '2026-11-07T13:00:00.000Z' })));
  await second;
  pending[0](Response.json(account()));
  await first;
  const ready = states.filter((state) => state.kind === 'ready');
  assert.equal(ready.length, 1);
  assert.equal(ready[0].account.expiresAt, '2026-11-07T13:00:00.000Z');
  controller.dispose();
});

test('the access view refreshes the account through the controller, not a fragment link', () => {
  const html = renderPage({
    page: 'app',
    origin: 'https://commander.example',
    loginEnabled: true,
    user: { sub: 'operator' },
    csrf: 'csrf-fixture',
    account: account(),
  });
  // href="/app#access" inside the #access view is same-document navigation: no
  // reload, no hashchange, no snapshot/session refetch. It promised a refresh
  // that never happened.
  assert.doesNotMatch(html, /<a class="button" href="\/app#access">Sessiegegevens vernieuwen<\/a>/);
  assert.match(
    html,
    /<button class="button" type="button" data-refresh-account>Sessiegegevens vernieuwen<\/button>/
  );
  // AccountPanel replaces [data-account-links] on every render, so the refresh
  // control must live outside that container to survive a snapshot update.
  const links = html.match(/<div class="account-actions" data-account-links>[\s\S]*?<\/div>/);
  assert.ok(links);
  assert.doesNotMatch(links[0], /data-refresh-account/);
});

test('public connection setup remains useful without browser admission and error messages stay inert', () => {
  const config = {
    origin: 'https://commander.example',
    mcpUrl: 'https://commander.example/mcp',
    authConfigured: true,
    loginEnabled: false,
  };
  const home = renderPage({ ...config, page: 'home' });
  assert.match(home, /Webaanmelding nog niet ingesteld/);
  assert.match(home, /href="\/connect"/);
  assert.doesNotMatch(home, /href="\/app\/login"/);
  const error = renderPage({
    ...config,
    page: 'error',
    error: {
      title: '<script>bad</script>',
      message: '" onmouseover="bad',
      retryHref: '//untrusted.example',
      retryLabel: 'Opnieuw',
    },
  });
  assert.match(error, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(error, /href="\/\/untrusted/);
  assert.doesNotMatch(error, /<script>bad/);
});

test('account rendering escapes identity and only offers same-issuer HTTPS management links', () => {
  const html = renderPage({
    page: 'app',
    origin: 'https://commander.example',
    loginEnabled: true,
    user: { sub: '<img src=x onerror=bad>' },
    csrf: 'csrf-fixture',
    account: account({
      subject: '<img src=x onerror=bad>',
      accountUrl: 'https://untrusted.example/account',
    }),
  });
  assert.match(html, /&lt;img src=x onerror=bad&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /href="https:\/\/untrusted/);
  assert.match(html, /href="https:\/\/identity\.example\/connections"/);
  assert.match(html, /Uitloggen bij Commander/);
  assert.match(html, /data-authenticated-identity/);
});

test('operator, gateway UI, and ChatGPT Sites define accessible control borders, inset focus, and dark-mode semantic tokens', () => {
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

  const operatorCss = read('../../packages/operator-web/src/operator.css');
  assert.match(operatorCss, /--control-border:\s*#73859a;/);
  assert.match(operatorCss, /--control-border-hover:\s*#5b7087;/);
  assert.equal((operatorCss.match(/--control-border:\s*#7a93ad;/g) || []).length, 2);
  assert.equal((operatorCss.match(/--control-border-hover:\s*#94acc4;/g) || []).length, 2);
  assert.match(operatorCss, /\.button\s*\{[^}]*border:\s*1px solid var\(--control-border\);/);
  assert.match(operatorCss, /\.button:hover\s*\{[^}]*border-color:\s*var\(--control-border-hover\);/);
  assert.match(operatorCss, /\.search-field\s*\{[^}]*border:\s*1px solid var\(--control-border\);/);
  assert.match(
    operatorCss,
    /\.filter-field select\s*\{[^}]*border:\s*1px solid var\(--control-border\);/
  );
  assert.match(operatorCss, /:focus-visible\s*\{\s*outline:\s*3px solid var\(--accent\);\s*outline-offset:\s*3px;\s*\}/);
  assert.match(operatorCss, /\.rail-content a:focus-visible\s*\{\s*outline-offset:\s*-3px;\s*\}/);
  assert.match(
    operatorCss,
    /\.client-guide summary:focus-visible\s*\{\s*outline-offset:\s*-3px;\s*\}/
  );

  const surface = createAppSurface({ bearerToken: 'operator-web-test-token' });
  for (const uiUri of [DEVICES_UI_URI, WORKSPACE_UI_URI]) {
    const uiHtml = surface.read(uiUri).contents[0].text;
    assert.match(
      uiHtml,
      /border:\s*1px solid var\(--color-border-primary,\s*light-dark\(#6f8076,\s*#85968b\)\);/
    );
    assert.match(uiHtml, /<main>[\s\S]*id="status"[\s\S]*<\/main>/);
    assert.match(uiHtml, /--color-ring-primary/);
  }

  const sitesCss = read('../../integrations/chatgpt-sites-commander/app/globals.css');
  for (const token of ['--muted', '--card-bg', '--card-border', '--card-foreground']) {
    assert.equal(
      (sitesCss.match(new RegExp(`${token}:\\s*#`, 'g')) || []).length,
      2,
      `${token} must be defined for both light and dark modes`
    );
    assert.match(sitesCss, new RegExp(`--color-${token.slice(2)}:\\s*var\\(${token}\\);`));
  }

  const sitesPage = read('../../integrations/chatgpt-sites-commander/app/page.tsx');
  assert.doesNotMatch(sitesPage, /\b(?:text|bg|border)-zinc-/);
  assert.match(sitesPage, /\btext-foreground\b/);
  assert.match(sitesPage, /\btext-muted\b/);
  assert.match(sitesPage, /\bbg-card-bg\b/);
  assert.match(sitesPage, /\bborder-card-border\b/);
  assert.match(sitesPage, /\btext-card-foreground\b/);
});

function createMockDom() {
  class MockText {
    constructor(value) {
      this.nodeType = 3;
      this.textContent = String(value);
    }
  }
  class MockElement {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
    }
    set textContent(value) {
      this.children = value === '' ? [] : [new MockText(value)];
    }
    get textContent() {
      return this.children.map((child) => child.textContent).join('');
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    addEventListener(name, callback) {
      this.listeners.set(name, callback);
    }
    closest() {
      return null;
    }
    querySelectorAll(selector) {
      const results = [];
      const matches = (node) => {
        if (node.nodeType !== 1) return false;
        if (selector === 'button.row-action') {
          return node.tagName === 'BUTTON' && node.className.split(/\s+/).includes('row-action');
        }
        if (selector === 'span.sr-only') {
          return node.tagName === 'SPAN' && node.className.split(/\s+/).includes('sr-only');
        }
        return false;
      };
      const walk = (node) => {
        for (const child of node.children) {
          if (matches(child)) results.push(child);
          if (child.nodeType === 1) walk(child);
        }
      };
      walk(this);
      return results;
    }
  }
  return {
    createElement: (tag) => new MockElement(tag),
    createTextNode: (value) => new MockText(value),
  };
}

test('brand and account links derive accessible names from visible DOM text and sr-only suffixes', async () => {
  for (const page of ['home', 'connect', 'app']) {
    const html = renderPage({
      page,
      origin: 'https://commander.example',
      mcpUrl: 'https://commander.example/mcp',
      loginEnabled: true,
      ...(page === 'app'
        ? { user: { sub: 'operator' }, csrf: 'csrf-fixture', account: account() }
        : {}),
    });
    const brandMatch = html.match(/<a class="brand"[^>]*>[\s\S]*?<\/a>/);
    assert.ok(brandMatch, `brand link must render on ${page}`);
    assert.doesNotMatch(brandMatch[0], /aria-label=/);
    assert.match(brandMatch[0], /<span>Commander<small>ChefGroep<\/small><\/span>/);

    if (page === 'app') {
      const accountMatch = html.match(/<a class="account-link"[^>]*>[\s\S]*?<\/a>/);
      assert.ok(accountMatch, 'account link must render on /app');
      assert.doesNotMatch(accountMatch[0], /aria-label=/);
      assert.match(
        accountMatch[0],
        /<span class="account-label"><strong data-account-subject>operator<\/strong><span>Browsersessie<\/span><\/span><span class="sr-only">[^<]*toegang[^<]*<\/span>/
      );
    }
  }

  const css = await readFile(
    new URL('../../packages/operator-web/src/operator.css', import.meta.url),
    'utf8'
  );
  const mobileBlock = css.match(/@media \(max-width: 1050px\) \{[\s\S]*?\n\}/);
  assert.ok(mobileBlock);
  assert.doesNotMatch(mobileBlock[0], /\.account-label\s*\{\s*display:\s*none;/);
  assert.match(
    mobileBlock[0],
    /\.account-label\s*\{[^}]*position:\s*absolute;[^}]*clip-path:\s*inset\(50%\);/
  );
});

test('DataTable and DataPanel row buttons use Bekijken plus unique sr-only identifiers across all four tables', () => {
  const document = createMockDom();
  const data = snapshot({
    devices: [
      { device_id: 'dev-1', health: 'healthy', lifecycle: 'active', route: 'local' },
      { device_id: 'dev-2', health: 'stale', lifecycle: 'active', route: 'remote' },
    ],
    sessions: [
      { session_id: 'sess-1', kind: 'oauth', sub: 'operator', created: '2026-09-24T12:00:00Z' },
      { session_id: 'sess-2', kind: 'oauth', sub: 'operator', created: '2026-09-24T12:01:00Z' },
    ],
    jobs: [
      { job_id: 'job-1', state: 'running', device_id: 'dev-1', session_id: 'sess-1' },
      { job_id: 'job-2', state: 'completed', device_id: 'dev-1', session_id: 'sess-1' },
    ],
    audit: [
      {
        audit_id: 'aud-1',
        device_id: 'dev-1',
        ts: '2026-09-24T12:00:00Z',
        action: 'exec',
        status: 'ok',
        redacted_summary: 'first',
      },
      {
        audit_id: 'aud-2',
        device_id: 'dev-1',
        ts: '2026-09-24T12:01:00Z',
        action: 'exec',
        status: 'ok',
        redacted_summary: 'second',
      },
    ],
  });

  const expected = {
    devices: ['Bekijken dev-1', 'Bekijken dev-2'],
    sessions: ['Bekijken sess-1', 'Bekijken sess-2'],
    jobs: ['Bekijken job-1', 'Bekijken job-2'],
    audit: ['Bekijken aud-1', 'Bekijken aud-2'],
  };

  for (const name of Object.keys(TABLES)) {
    const host = document.createElement('div');
    const panel = DataPanel(document, host, name, {
      onInspect: () => {
        /* empty */
      },
    });
    panel.show(data);
    const buttons = host.querySelectorAll('button.row-action');
    assert.equal(buttons.length, 2, `${name} should render two row action buttons`);
    for (const button of buttons) {
      assert.equal(
        button.hasAttribute('aria-label'),
        false,
        `${name} button must not use aria-label`
      );
      assert.equal(button.children[0].textContent, 'Bekijken');
      assert.equal(button.querySelectorAll('span.sr-only').length, 1);
    }
    assert.deepEqual(
      buttons.map((button) => button.textContent),
      expected[name]
    );
  }

  // Fallback resolution when identity is omitted prioritizes job_id/audit_id/session_id over device_id.
  const fallbackTable = DataTable(
    document,
    TABLES.jobs.columns,
    [
      { job_id: 'job-99', device_id: 'dev-1', state: 'running', session_id: 'sess-1' },
      { audit_id: 'aud-99', device_id: 'dev-1', state: 'ok', session_id: 'sess-1' },
      { ts: '2026-09-24T12:05:00Z', state: 'ok' },
    ],
    {
      label: 'Fallback',
      onInspect: () => {
        /* empty */
      },
    }
  );
  assert.deepEqual(
    fallbackTable.querySelectorAll('button.row-action').map((button) => button.textContent),
    ['Bekijken job-99', 'Bekijken aud-99', 'Bekijken 2026-09-24T12:05:00Z']
  );
});
