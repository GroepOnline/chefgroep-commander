import { DaytonaSandboxProvider } from './daytona.js';
import { TargetFabric } from './fabric.js';

const DEFAULT_DAYTONA_API_URL = 'https://app.daytona.io/api';
const OFFICIAL_DASHBOARD_URL = 'https://app.daytona.io/dashboard/sandboxes';
const DEFAULT_DAYTONA_TARGET = 'eu';
const DAYTONA_KEY = /^dtn_[A-Za-z0-9]{64}$/;
const DEFAULT_APPROVED_API_HOSTS = Object.freeze(['app.daytona.io']);
const APPROVED_HOSTS_ENV = 'COMMANDER_DAYTONA_APPROVED_API_HOSTS';
// Daytona SDK exposes internal HTTP telemetry only when one of these toggles is
// explicitly enabled (see @daytona/sdk@0.207.0 Daytona init telemetry branch).
// Commander policy is "no third-party telemetry egress" so we reject every
// opt-in path before the SDK has a chance to honour it.
const OTEL_DISABLED_ENV_KEYS = Object.freeze([
  'DAYTONA_OTEL_ENABLED',
  'DAYTONA_EXPERIMENTAL_OTEL_ENABLED',
]);

export class DaytonaRuntimeConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DaytonaRuntimeConfigError';
  }
}

function rejectExperimentalOtel(env) {
  for (const key of OTEL_DISABLED_ENV_KEYS) {
    if (String(env[key] || '').trim().toLowerCase() === 'true') {
      throw new DaytonaRuntimeConfigError(
        key + '=true is rejected: Commander policy forbids SDK telemetry egress',
      );
    }
  }
}

function approvedApiHosts(env, configuredHosts) {
  const raw = configuredHosts ?? env[APPROVED_HOSTS_ENV]
    ?? env.COMMANDER_DAYTONA_APPROVED_HOSTS
    ?? env.DAYTONA_API_ALLOWED_HOSTS
    ?? env.DAYTONA_ALLOWED_API_HOSTS;
  if (raw === undefined || raw === null || raw === '') return new Set(DEFAULT_APPROVED_API_HOSTS);
  const values = Array.isArray(raw) ? raw : String(raw).split(',');
  const hosts = new Set();
  for (const value of values) {
    const host = String(value).trim().toLowerCase();
    // Host entries are deliberately hostnames/IP literals only. A URL, path,
    // wildcard, or userinfo entry would make the policy ambiguous.
    if (!host || host.includes('://') || host.includes('/') || host.includes('?')
      || host.includes('#') || host.includes('@')) {
      throw new DaytonaRuntimeConfigError(APPROVED_HOSTS_ENV + ' contains an invalid host');
    }
    try {
      const candidate = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host;
      const parsed = new URL('https://' + candidate);
      if (parsed.hostname !== candidate || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.port) {
        throw new Error('invalid host');
      }
      hosts.add(parsed.hostname);
    } catch {
      throw new DaytonaRuntimeConfigError(APPROVED_HOSTS_ENV + ' contains an invalid host');
    }
  }
  if (!hosts.size) throw new DaytonaRuntimeConfigError(APPROVED_HOSTS_ENV + ' must contain at least one host');
  return hosts;
}

function runtimeConfig(env, { approvedApiHosts: configuredHosts } = {}) {
  if (String(env.COMMANDER_DAYTONA_TARGETS || '').trim() !== '1') {
    throw new DaytonaRuntimeConfigError('COMMANDER_DAYTONA_TARGETS=1 is required to enable Daytona targets');
  }
  // Reject any opt-in to SDK telemetry before reading credentials. The SDK
  // honours DAYTONA_OTEL_ENABLED / DAYTONA_EXPERIMENTAL_OTEL_ENABLED regardless
  // of our config; this guard fails closed before the SDK is loaded.
  rejectExperimentalOtel(env);
  const apiKey = String(env.DAYTONA_API_KEY || '').trim();
  if (!DAYTONA_KEY.test(apiKey)) {
    throw new DaytonaRuntimeConfigError('DAYTONA_API_KEY missing or invalid in Commander service environment');
  }
  const apiUrl = String(env.DAYTONA_API_URL || DEFAULT_DAYTONA_API_URL).trim().replace(/\/$/, '');
  let parsedApiUrl;
  try {
    parsedApiUrl = new URL(apiUrl);
  } catch {
    throw new DaytonaRuntimeConfigError('DAYTONA_API_URL must be a valid HTTPS URL');
  }
  if (parsedApiUrl.protocol !== 'https:' || parsedApiUrl.username || parsedApiUrl.password
    || parsedApiUrl.hash || parsedApiUrl.search) {
    throw new DaytonaRuntimeConfigError('DAYTONA_API_URL must use https');
  }
  const hosts = approvedApiHosts(env, configuredHosts);
  if (!hosts.has(parsedApiUrl.hostname)) {
    throw new DaytonaRuntimeConfigError(
      'DAYTONA_API_URL host is not approved; configure ' + APPROVED_HOSTS_ENV + ' for an explicit self-host',
    );
  }
  const target = String(env.DAYTONA_TARGET || DEFAULT_DAYTONA_TARGET).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(target)) {
    throw new DaytonaRuntimeConfigError('DAYTONA_TARGET must be a lowercase target identifier');
  }
  return {
    apiKey,
    apiUrl,
    target,
    otelEnabled: false,
    dashboardUrl: parsedApiUrl.hostname === 'app.daytona.io' ? OFFICIAL_DASHBOARD_URL : null,
  };
}

export async function createDaytonaTargetFabric({
  env = process.env,
  loadSdk = () => import('@daytona/sdk'),
  image = 'ubuntu:24.04',
  grantBroker = null,
  artifactResolver = null,
  repositoryPolicy = null,
  now = () => Date.now(),
  approvedApiHosts: configuredHosts = undefined,
} = {}) {
  const config = runtimeConfig(env, { approvedApiHosts: configuredHosts });
  const sdk = await loadSdk();
  if (typeof sdk?.Daytona !== 'function' || typeof sdk?.Image?.base !== 'function') {
    throw new DaytonaRuntimeConfigError('@daytona/sdk must export Daytona and Image.base');
  }

  let client;
  try {
    client = new sdk.Daytona(config);
  } catch (error) {
    const errorName = String(error?.name || 'Error');
    throw new DaytonaRuntimeConfigError('Daytona SDK initialization failed (' + errorName + ')');
  }
  const provider = new DaytonaSandboxProvider({
    client,
    target: config.target,
    image,
    imageFactory: (ref) => sdk.Image.base(ref),
    dashboardUrl: config.dashboardUrl,
    grantBroker,
    artifactResolver,
    now,
  });
  return new TargetFabric({ providers: [provider], repositoryPolicy });
}
