import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSnapshotController,
  decodeSnapshot,
  SnapshotError,
} from '../../packages/operator-web/src/snapshot.mjs';
import { mountCopyActions } from '../../packages/operator-web/src/components.mjs';
import { clearAuthenticatedState } from '../../packages/operator-web/src/app.mjs';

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
    () => decodeSnapshot(snapshot({ devices: [{ device_id: 'a', health: 'healthy', lifecycle: 'active' }] })),
    SnapshotError,
  );
  assert.throws(
    () => decodeSnapshot(snapshot({ availability: { ...snapshot().availability, jobs: 'ready-ish' } })),
    SnapshotError,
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
  assert.deepEqual(states.map(({ kind }) => kind), ['loading', 'unauthorized']);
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
    fetch: async () => ++call === 1
      ? Response.json(snapshot())
      : new Response('down', { status: 503 }),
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
    addEventListener(_name, callback) { listener = callback; },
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
    replaceChildren() { this.children = []; },
  };
  const observed = {
    textContent: '24 sep 2026 14:00:00',
    attributes: new Map([['datetime', '2026-09-24T12:00:00.000Z']]),
    removeAttribute(name) { this.attributes.delete(name); },
  };
  clearAuthenticatedState(identity, observed);
  assert.deepEqual(identity.children, []);
  assert.equal(identity.hidden, true);
  assert.equal(identity.dataset.state, 'unauthorized');
  assert.equal(observed.attributes.has('datetime'), false);
  assert.equal(observed.textContent, 'Geen actuele waarneming');
});
