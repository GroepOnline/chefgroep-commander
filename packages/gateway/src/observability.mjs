/** Opt-in gateway diagnostics. Never pass request objects or caught errors here. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const RELEASE = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url))).version;
const SERVICE = 'chefgroep-commander-gateway';
const TAGS = Object.freeze({ service: SERVICE, repository: 'GroepOnline/chefgroep-commander', runtime: 'node', release: RELEASE });
const OPERATIONS = new Set(['gateway_startup', 'gateway_listen', 'gateway_rpc', 'gateway_close']);
const ENVIRONMENTS = new Set(['production', 'staging', 'development', 'test']);
const SHUTDOWN_MS = 250;
const CLI_COMMAND_KEYS = new Set(['command', 'arg_count', 'duration_ms', 'exit_code', 'success', 'os', 'node_version']);
const CLI_ERROR_KEYS = new Set(['command', 'error_type']);
const PLATFORMS = new Set(['aix', 'android', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32']);

function endpoint(value, dsn = false) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.password || (!dsn && url.username) || url.search || url.hash) return null;
    if (dsn && (!url.username || !/\/\d+$/.test(url.pathname))) return null;
    return url.href.replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** Rebuild, never merge. Even SDK scope/context enrichment is untrusted. */
export function sanitizeSentryEvent(event) {
  const operation = event?.tags?.operation;
  if (!OPERATIONS.has(operation) || event?.exception?.values?.[0]?.type !== 'GatewayOperationError' || event.type) return null;
  return {
    event_id: randomUUID().replaceAll('-', ''),
    level: 'error',
    exception: { values: [{ type: 'GatewayOperationError', value: 'Gateway operation failed' }] },
    tags: { ...TAGS, operation },
    release: RELEASE,
  };
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeCliProperties(event, properties, { allowExtra = false } = {}) {
  if (!plainObject(properties)) return null;
  const keys = event === 'cli_command' ? CLI_COMMAND_KEYS : event === 'cli_error' ? CLI_ERROR_KEYS : null;
  if (!keys) return null;
  if (!allowExtra && Reflect.ownKeys(properties).some((key) => typeof key !== 'string' || !keys.has(key))) return null;
  const candidate = allowExtra
    ? Object.fromEntries([...keys].filter((key) => Object.hasOwn(properties, key)).map((key) => [key, properties[key]]))
    : properties;
  if (candidate.command !== 'gateway-start') return null;
  if (event === 'cli_error') {
    return typeof candidate.error_type === 'string' && /^[A-Za-z][A-Za-z0-9_$]{0,63}$/.test(candidate.error_type)
      ? { command: candidate.command, error_type: candidate.error_type }
      : null;
  }
  if (!Number.isInteger(candidate.arg_count) || candidate.arg_count < 0 || candidate.arg_count > 5) return null;
  if (!Number.isFinite(candidate.duration_ms) || candidate.duration_ms < 0) return null;
  if (!Number.isInteger(candidate.exit_code) || ![0, 1].includes(candidate.exit_code)) return null;
  if (typeof candidate.success !== 'boolean' || candidate.success !== (candidate.exit_code === 0)) return null;
  if (typeof candidate.os !== 'string' || !PLATFORMS.has(candidate.os)) return null;
  if (typeof candidate.node_version !== 'string' || !/^v\d+\.\d+\.\d+(?:[-+].*)?$/.test(candidate.node_version)) return null;
  return {
    command: candidate.command,
    arg_count: candidate.arg_count,
    duration_ms: Math.round(candidate.duration_ms),
    exit_code: candidate.exit_code,
    success: candidate.success,
    os: candidate.os,
    node_version: candidate.node_version,
  };
}

/** Public analytics API accepts no arbitrary properties, even on known events. */
export function allowedAnalyticsEvent(event, properties) {
  if (event === 'analytics_initialized') {
    return plainObject(properties) && Reflect.ownKeys(properties).length === 0;
  }
  return safeCliProperties(event, properties) !== null;
}

function analyticsMessage(event = 'analytics_initialized', properties = {}) {
  return {
    event,
    distinctId: SERVICE,
    properties: { ...TAGS, ...properties, $process_person_profile: false, $geoip_disable: true },
  };
}

function safeWireAnalytics(eventData) {
  if (!plainObject(eventData)) return null;
  if (eventData.event === 'analytics_initialized') return analyticsMessage();
  const properties = safeCliProperties(eventData.event, eventData.properties, { allowExtra: true });
  return properties ? analyticsMessage(eventData.event, properties) : null;
}

/** SDKs are lazy and isolated. Import/setup/transport errors never affect serving. */
export function createObservability({ env = process.env, loadSentry = () => import('@sentry/node'), loadPostHog = () => import('posthog-node'), fetchImpl = globalThis.fetch } = {}) {
  const dsn = endpoint(env.SENTRY_DSN, true);
  const posthogKey = typeof env.POSTHOG_API_KEY === 'string' && env.POSTHOG_API_KEY.trim() ? env.POSTHOG_API_KEY : null;
  const posthogHost = endpoint(env.POSTHOG_HOST || 'https://k.chefgroep.online');
  const environment = ENVIRONMENTS.has(env.SENTRY_ENVIRONMENT) ? env.SENTRY_ENVIRONMENT : 'production';
  // Release metadata cannot be arbitrary operator text (paths/identities/secrets).
  const release = env.SENTRY_RELEASE === RELEASE ? env.SENTRY_RELEASE : RELEASE;
  let sentry;
  let posthog;
  let started = false;
  let closed = false;
  let closing;
  let starting;
  const abort = new AbortController();

  function captureError(operation) {
    if (closed || !OPERATIONS.has(operation)) return false;
    try {
      sentry?.captureEvent({ exception: { values: [{ type: 'GatewayOperationError' }] }, tags: { operation } });
      return Boolean(sentry);
    } catch {
      return false; // Optional diagnostics must never change gateway behavior.
    }
  }

  function capture(event, properties = {}) {
    if (closed || !allowedAnalyticsEvent(event, properties)) return false;
    try {
      const safe = event === 'analytics_initialized' ? {} : safeCliProperties(event, properties);
      posthog?.capture(analyticsMessage(event, safe));
      return Boolean(posthog);
    } catch {
      return false;
    }
  }

  function start({ startupFailed = false, emitInitialized = true } = {}) {
    if (started || closed) return starting || Promise.resolve();
    started = true;
    const setup = [];
    if (dsn) {
      setup.push(Promise.resolve().then(loadSentry).then((sdk) => {
        if (closed) return;
        sentry = new sdk.NodeClient({
          dsn, environment, release,
          sendDefaultPii: false, defaultIntegrations: false, integrations: [],
          skipOpenTelemetrySetup: true, tracesSampleRate: 0,
          beforeSend: (event) => {
            const safe = sanitizeSentryEvent(event);
            return safe ? { ...safe, environment } : null;
          },
          beforeSendTransaction: () => null,
          beforeBreadcrumb: () => null,
          enableLogs: false, sendClientReports: false,
          transportOptions: { timeout: SHUTDOWN_MS, keepAlive: false },
          transport: (options) => {
            const transport = sdk.makeNodeTransport(options);
            return {
              flush: (timeout) => transport.flush(timeout),
              send: (envelope) => {
                // Final wire boundary also drops attachments, sessions, traces,
                // SDK metadata and any enrichment after beforeSend.
                const items = envelope[1].flatMap(([header, payload]) => {
                  const safe = header.type === 'event' ? sanitizeSentryEvent(payload) : null;
                  return safe ? [[{ type: 'event' }, { ...safe, environment }]] : [];
                });
                if (closed || !items.length) return Promise.resolve({});
                return transport.send([{ sent_at: new Date().toISOString(), event_id: items[0][1].event_id }, items]);
              },
            };
          },
        });
        sentry.init();
        if (startupFailed) captureError('gateway_startup');
      }).catch(() => { sentry = undefined; }));
    }
    if (posthogKey && posthogHost) {
      setup.push(Promise.resolve().then(loadPostHog).then(({ PostHog }) => {
        if (closed) return;
        posthog = new PostHog(posthogKey, {
          host: posthogHost, disableGeoip: true, enableExceptionAutocapture: false,
          disableRemoteConfig: true, flushAt: 1, flushInterval: 0,
          fetchRetryCount: 0, requestTimeout: SHUTDOWN_MS,
          before_send: (event) => safeWireAnalytics(event),
          fetch: async (url, options) => {
            // SDK-owned envelope fields are not permission to export machine or
            // scope data. Only one fixed, non-person aggregate is serialized.
            if (closed || url !== `${posthogHost}/batch/` || options?.method !== 'POST') throw new Error('Telemetry transport disabled');
            const input = JSON.parse(options.body);
            if (!Array.isArray(input.batch) || input.batch.length !== 1) throw new Error('Telemetry event rejected');
            const message = safeWireAnalytics(input.batch[0]);
            if (!message) throw new Error('Telemetry event rejected');
            return fetchImpl(`${posthogHost}/batch/`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ api_key: posthogKey, batch: [{ event: message.event, distinct_id: SERVICE, properties: message.properties }] }),
              signal: AbortSignal.any([abort.signal, AbortSignal.timeout(SHUTDOWN_MS)]),
            });
          },
        });
        posthog.on?.('error', () => { /* Expected best-effort transport failure. */ });
        if (emitInitialized) capture('analytics_initialized');
      }).catch(() => { posthog = undefined; }));
    }
    starting = Promise.allSettled(setup);
    return starting;
  }

  function close() {
    if (closing) return closing;
    closed = true;
    abort.abort();
    closing = (async () => {
      let timer;
      try {
        await Promise.race([
          Promise.allSettled([
            Promise.resolve().then(() => sentry?.close(SHUTDOWN_MS)),
            Promise.resolve().then(() => posthog?.shutdown(SHUTDOWN_MS)),
          ]),
          new Promise((resolve) => { timer = setTimeout(resolve, SHUTDOWN_MS); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    })();
    return closing;
  }

  return Object.freeze({ start, close, capture, captureError });
}
