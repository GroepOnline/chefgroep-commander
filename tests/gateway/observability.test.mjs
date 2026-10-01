import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate as tick } from 'node:timers/promises';
import { createObservability, sanitizeSentryEvent } from '../../packages/gateway/src/observability.mjs';

// These are synthetic test credentials; no test contacts a collector.
const env = { SENTRY_DSN: 'https://public@example.invalid/1', POSTHOG_API_KEY: 'test-project-key' };
const sensitive = 'PRIVATE-command-argv-stdin-stdout-stderr-prompt-/secret/path-image-bearer-oauth-user-device-session-job-request-email';

function harness(overrides = {}) {
  const captured = { sentry: [], posthog: [], wire: [] };
  let sentryOptions;
  let posthogOptions;
  const loadSentry = async () => ({
    NodeClient: class {
      constructor(options) { sentryOptions = options; }
      init() {}
      captureEvent(event) { captured.sentry.push(sentryOptions.beforeSend(event)); }
      close() { return overrides.shutdown?.(); }
    },
    makeNodeTransport: () => ({
      send: async (envelope) => { captured.wire.push(envelope); return {}; },
      flush: async () => true,
    }),
  });
  const loadPostHog = async () => ({
    PostHog: class {
      constructor(key, options) { assert.equal(key, env.POSTHOG_API_KEY); posthogOptions = options; }
      capture(event) { captured.posthog.push(event); }
      shutdown() { return overrides.shutdown?.(); }
      on() {}
    },
  });
  const observability = createObservability({ env: { ...env, ...overrides.env }, loadSentry, loadPostHog,
    fetchImpl: async (url, options) => { captured.wire.push({ url, ...options }); return new Response('{}'); },
  });
  return { observability, captured, sentryOptions: () => sentryOptions, posthogOptions: () => posthogOptions };
}

test('without keys no SDK loads or network calls occur', async () => {
  let loads = 0;
  const fail = () => { loads++; throw new Error(sensitive); };
  const obs = createObservability({ env: {}, loadSentry: fail, loadPostHog: fail, fetchImpl: fail });
  obs.start();
  await tick();
  assert.equal(obs.capture('analytics_initialized'), false);
  assert.equal(obs.captureError('gateway_rpc'), false);
  await obs.close();
  assert.equal(loads, 0);
});

test('only known events with zero caller properties are accepted', async () => {
  const h = harness();
  h.observability.start();
  await tick();
  assert.equal(h.captured.posthog.length, 1);
  for (const name of [sensitive, '$identify', '$exception', 'terminal', 'session_replay']) {
    assert.equal(h.observability.capture(name), false);
  }
  for (const properties of [{ command: sensitive }, { service: sensitive }, { distinct_id: sensitive }, { [Symbol('secret')]: sensitive }, [], null, sensitive]) {
    assert.equal(h.observability.capture('analytics_initialized', properties), false);
  }
  assert.equal(h.captured.posthog.length, 1);
  assert.equal(h.observability.captureError(sensitive), false);
  assert.equal(h.observability.captureError(new Error(sensitive)), false);
  assert.equal(h.observability.capture('cli_command', {
    command: 'gateway-start', arg_count: 1, duration_ms: 12.4, exit_code: 0,
    success: true, os: process.platform, node_version: process.version,
  }), true);
  assert.equal(h.observability.capture('cli_error', {
    command: 'gateway-start', error_type: 'Error',
  }), true);
  for (const [event, properties] of [
    ['cli_command', { command: 'gateway-start', args: [sensitive] }],
    ['cli_error', { command: 'gateway-start', error_type: 'Error', error_message: sensitive }],
    ['cli_error', { command: 'gateway-start', error_type: sensitive }],
  ]) {
    assert.equal(h.observability.capture(event, properties), false);
  }
  assert.ok(!JSON.stringify(h.captured).includes(sensitive));
  h.observability.captureError('gateway_rpc');
  assert.equal(h.captured.sentry.length, 1);
  assert.ok(!JSON.stringify(h.captured).includes(sensitive));
  await h.observability.close();
});

test('Sentry reconstructs events and final envelopes, dropping all sensitive enrichment', async () => {
  const h = harness({ env: { SENTRY_RELEASE: sensitive, SENTRY_ENVIRONMENT: sensitive } });
  h.observability.start({ startupFailed: true });
  await tick();
  const options = h.sentryOptions();
  assert.equal(options.sendDefaultPii, false);
  assert.equal(options.defaultIntegrations, false);
  assert.deepEqual(options.integrations, []);
  assert.equal(options.skipOpenTelemetrySetup, true);
  assert.equal(options.tracesSampleRate, 0);
  assert.equal(options.sendClientReports, false);
  assert.equal(options.enableLogs, false);
  const tainted = {
    event_id: sensitive, message: sensitive, request: { data: sensitive }, user: { id: sensitive },
    contexts: { trace: sensitive }, extra: { data: sensitive }, breadcrumbs: [sensitive], server_name: sensitive,
    environment: sensitive, release: sensitive, tags: { operation: 'gateway_rpc', secret: sensitive },
    exception: { values: [{ type: 'GatewayOperationError', value: sensitive, stacktrace: { frames: [{ filename: sensitive }] } }] },
  };
  const safe = options.beforeSend(tainted);
  assert.ok(!JSON.stringify(safe).includes(sensitive));
  assert.equal(safe.environment, 'production');
  assert.equal(safe.release, JSON.parse(readFileSync(new URL('../../package.json', import.meta.url))).version);
  assert.equal(options.beforeSendTransaction(tainted), null);
  assert.equal(options.beforeBreadcrumb(tainted), null);
  assert.equal(sanitizeSentryEvent({ ...tainted, tags: { operation: sensitive } }), null);
  assert.equal(sanitizeSentryEvent({ ...tainted, type: 'transaction' }), null);
  assert.equal(sanitizeSentryEvent({ exception: { values: [{ type: sensitive }] } }), null);
  const transport = options.transport({});
  await transport.send([{ trace: sensitive, sdk: sensitive }, [[{ type: 'event', extra: sensitive }, tainted], [{ type: 'attachment' }, sensitive], [{ type: 'session' }, tainted]]]);
  assert.equal(h.captured.wire.length, 1);
  assert.equal(h.captured.wire[0][1].length, 1);
  assert.ok(!JSON.stringify(h.captured.wire).includes(sensitive));
  await h.observability.close();
});

test('PostHog final wire boundary removes SDK enrichment and denies other endpoints', async () => {
  const h = harness();
  h.observability.start();
  await tick();
  const options = h.posthogOptions();
  assert.equal(options.host, 'https://k.chefgroep.online');
  assert.equal(options.enableExceptionAutocapture, false);
  assert.equal(options.disableGeoip, true);
  assert.equal(options.fetchRetryCount, 0);
  assert.equal(options.before_send({ event: sensitive }), null);
  assert.ok(!JSON.stringify(options.before_send({ event: 'analytics_initialized', properties: { data: sensitive } })).includes(sensitive));
  const safeCli = options.before_send({
    event: 'cli_command', distinctId: sensitive,
    properties: {
      command: 'gateway-start', arg_count: 2, duration_ms: 20, exit_code: 0,
      success: true, os: process.platform, node_version: process.version,
      $lib: sensitive, args: [sensitive],
    },
  });
  assert.ok(safeCli);
  assert.ok(!JSON.stringify(safeCli).includes(sensitive));
  const body = JSON.stringify({ batch: [{ event: 'analytics_initialized', distinct_id: sensitive, uuid: sensitive, properties: { data: sensitive } }], extra: sensitive });
  await options.fetch(`${options.host}/batch/`, { method: 'POST', body, headers: { Authorization: sensitive } });
  assert.equal(h.captured.wire.length, 1);
  assert.ok(!JSON.stringify(h.captured.wire).includes(sensitive));
  const payload = JSON.parse(h.captured.wire[0].body);
  assert.equal(payload.batch[0].properties.$process_person_profile, false);
  assert.equal(payload.batch[0].properties.$geoip_disable, true);
  for (const url of [`${options.host}/flags/`, 'https://example.invalid/batch/']) {
    await assert.rejects(options.fetch(url, { method: 'POST', body }));
  }
  await assert.rejects(options.fetch(`${options.host}/batch/`, { method: 'POST', body: JSON.stringify({ batch: [{ event: sensitive }] }) }));
  await h.observability.close();
});

test('CLI-only observability can suppress the generic initialization event', async () => {
  const h = harness();
  await h.observability.start({ emitInitialized: false });
  assert.equal(h.captured.posthog.length, 0);
  assert.equal(h.observability.capture('cli_error', {
    command: 'gateway-start', error_type: 'Error',
  }), true);
  assert.equal(h.captured.posthog.length, 1);
  await h.observability.close();
});

test('invalid endpoints disable SDKs and custom HTTPS PostHog host is honored', async () => {
  const h = harness({ env: { SENTRY_DSN: 'http://public@example.invalid/1', POSTHOG_HOST: 'https://user:pass@example.invalid' } });
  h.observability.start();
  await tick();
  assert.equal(h.sentryOptions(), undefined);
  assert.equal(h.posthogOptions(), undefined);
  await h.observability.close();
  const custom = harness({ env: { POSTHOG_HOST: 'https://collector.example.invalid' } });
  custom.observability.start();
  await tick();
  assert.equal(custom.posthogOptions().host, 'https://collector.example.invalid');
  await custom.observability.close();
});

test('shutdown is bounded, idempotent and prevents late setup or new capture', async () => {
  const h = harness({ shutdown: () => new Promise(() => {}) });
  h.observability.start();
  h.observability.start();
  await tick();
  assert.equal(h.captured.posthog.length, 1);
  const start = performance.now();
  const closing = h.observability.close();
  assert.equal(h.observability.close(), closing);
  await closing;
  assert.ok(performance.now() - start < 1000);
  assert.equal(h.observability.capture('analytics_initialized'), false);
  assert.equal(h.observability.captureError('gateway_rpc'), false);
  let resolve;
  let initialized = false;
  const obs = createObservability({ env, loadSentry: () => new Promise((done) => { resolve = done; }), loadPostHog: async () => { throw new Error(sensitive); } });
  obs.start();
  await tick();
  await obs.close();
  resolve({ NodeClient: class { constructor() { initialized = true; } } });
  await tick();
  assert.equal(initialized, false);
});

test('SDK import, initialization, capture and shutdown failures are swallowed', async () => {
  const fail = () => { throw new Error(sensitive); };
  const obs = createObservability({ env, loadSentry: fail, loadPostHog: fail });
  obs.start();
  await tick();
  await obs.close();
  const failing = createObservability({ env, loadSentry: async () => ({ NodeClient: class { init() {} captureEvent() { fail(); } close() { fail(); } } }),
    loadPostHog: async () => ({ PostHog: class { capture() { fail(); } shutdown() { fail(); } } }),
  });
  failing.start();
  await tick();
  assert.equal(failing.capture('analytics_initialized'), false);
  assert.equal(failing.captureError('gateway_rpc'), false);
  await failing.close();
});
