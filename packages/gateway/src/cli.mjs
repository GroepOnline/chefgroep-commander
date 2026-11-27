#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createGateway, isRemoteGatewayBind, resolveGatewayBind } from './server.mjs';
import { RemoteDeviceRouter, parseDeviceRoutes } from './remote-router.mjs';
import { resolveExecPolicyClass } from './exec-policy.mjs';
import { GatewayAuthError, bearerFromTokenFile, normalizeBearerToken } from './auth.mjs';
import { createObservability } from './observability.mjs';
import { getLocalIdentity } from '../../jobs/src/identity.js';
import { Policy, parseDeviceInventory } from '../../policy/src/index.js';
import { defaultScreenOutputDir } from '../../screen/src/index.js';
import {
  CommandWorkloadGrantBroker,
  GitHubRepositoryPolicy,
  createDaytonaTargetFabric,
  createSpaceSandboxProvider,
  TargetFabric,
} from '../../targets/src/index.js';

const SCREEN_CAPTURE_MAX_FILES = 32;
const SCREEN_CAPTURE_MAX_BYTES = 256 * 1024 * 1024;

function positivePort(raw, fallback = 18791) {
  const value = Number(raw ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('COMMANDER_PORT must be an integer between 1 and 65535');
  }
  return value;
}

function enabled(raw) {
  return ['1', 'true', 'yes', 'on'].includes(
    String(raw ?? '')
      .trim()
      .toLowerCase()
  );
}

function screenRetentionMs(raw) {
  const value = raw == null || raw === '' ? 15 * 60_000 : Number(raw);
  if (!Number.isInteger(value) || value < 60_000 || value > 24 * 60 * 60_000) {
    throw new Error('COMMANDER_SCREEN_RETENTION_MS must be between 60000 and 86400000');
  }
  return value;
}

function screenPerMinute(raw) {
  const value = raw == null || raw === '' ? 12 : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 600) {
    throw new Error('COMMANDER_SCREEN_PER_MINUTE must be an integer between 1 and 600');
  }
  return value;
}

function loadTokenFile(envName, { allowBlank = false } = {}) {
  const file = process.env[envName];
  if (!file) return null;
  const raw = fs.readFileSync(path.resolve(file), 'utf8');
  if (allowBlank) return bearerFromTokenFile(raw);
  return normalizeBearerToken(raw);
}

function loadDeviceInventory() {
  const file = process.env.COMMANDER_DEVICE_INVENTORY_FILE;
  const inline = process.env.COMMANDER_DEVICE_INVENTORY;
  if (file && inline) {
    throw new Error(
      'set only one of COMMANDER_DEVICE_INVENTORY_FILE or COMMANDER_DEVICE_INVENTORY'
    );
  }
  const raw = file ? fs.readFileSync(path.resolve(file), 'utf8') : inline;
  return parseDeviceInventory(raw);
}

function csvConfig(raw, name, { required = false, fallback = [] } = {}) {
  if (raw == null || String(raw).trim() === '') {
    if (required) throw new Error(`${name} must contain at least one value`);
    return [...fallback];
  }
  const values = String(raw)
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (!values.length) throw new Error(`${name} must contain at least one value`);
  return values;
}

function githubRepositoryPolicy() {
  const ownersRaw = process.env.COMMANDER_GITHUB_ALLOWED_OWNERS;
  if (ownersRaw == null || String(ownersRaw).trim() === '') return null;
  return new GitHubRepositoryPolicy({
    allowedOwners: csvConfig(ownersRaw, 'COMMANDER_GITHUB_ALLOWED_OWNERS', { required: true }),
    allowedHosts: csvConfig(
      process.env.COMMANDER_GITHUB_ALLOWED_HOSTS,
      'COMMANDER_GITHUB_ALLOWED_HOSTS',
      { fallback: ['github.com'] }
    ),
  });
}

function grantHelperEnv() {
  const keys = csvConfig(
    process.env.COMMANDER_GITHUB_GRANT_HELPER_ENV_KEYS,
    'COMMANDER_GITHUB_GRANT_HELPER_ENV_KEYS'
  );
  const out = {};
  for (const key of keys) {
    if (!/^[A-Z_][A-Z0-9_]{0,127}$/.test(key)) {
      throw new Error('COMMANDER_GITHUB_GRANT_HELPER_ENV_KEYS contains an invalid environment key');
    }
    if (process.env[key] !== undefined) out[key] = process.env[key];
  }
  return out;
}

const identity = getLocalIdentity();
const deviceId = process.env.COMMANDER_DEVICE_ID || identity.device_id;
const cwd = path.resolve(process.env.COMMANDER_CWD || process.cwd());
const fleetHost = String(process.env.COMMANDER_FLEET_HOST || '').trim();
const allowManagedContainerBind = enabled(process.env.COMMANDER_MANAGED_CONTAINER_BIND);
const host = process.env.COMMANDER_HOST || (allowManagedContainerBind ? '0.0.0.0' : '127.0.0.1');
const port = positivePort(process.env.COMMANDER_PORT || process.env.PORT);
const allowedDirectories = (process.env.COMMANDER_ALLOWED_DIRS || cwd)
  .split(path.delimiter)
  .map((value) => value.trim())
  .filter(Boolean)
  .map((value) => path.resolve(value));
// Sandboxed exec now fails closed on backends that cannot install OS
// isolation. Deployments that intentionally grant ambient-authority execution
// opt in by declaring the trusted class here; the default stays sandboxed.
const execPolicyClass = resolveExecPolicyClass(process.env.COMMANDER_EXEC_POLICY_CLASS);
const taskPolicy =
  execPolicyClass === 'trusted'
    ? Policy.trusted({
        principal: { id: 'gateway-machine-task', kind: 'chatgpt' },
        allowedDirectories,
        rateLimits: { execPerMinute: 60, writePerMinute: 120 },
        budgets: { wallTimeMs: 120_000, stepCount: 50 },
      })
    : null;
const deviceRoutes = parseDeviceRoutes(process.env.COMMANDER_DEVICE_ROUTES);
const deviceRegistry = loadDeviceInventory();
const bearerFileConfigured = Boolean(process.env.COMMANDER_BEARER_TOKEN_FILE);
const incomingBearerToken = loadTokenFile('COMMANDER_BEARER_TOKEN_FILE', { allowBlank: true });
if (
  bearerFileConfigured &&
  !incomingBearerToken &&
  !isRemoteGatewayBind(
    resolveGatewayBind(
      { host, ...(fleetHost ? { fleetHost } : {}), allowManagedContainerBind },
      process.env
    )
  )
) {
  throw new GatewayAuthError('bearer token must not be empty');
}
const oauthConfigNames = [
  'COMMANDER_OAUTH_RESOURCE',
  'COMMANDER_OAUTH_AUTHORIZATION_SERVER',
  'COMMANDER_OAUTH_INTROSPECTION_URL',
  'COMMANDER_OAUTH_SERVICE_TOKEN_FILE',
  'COMMANDER_OAUTH_PLANE',
];
const oauthJwksUrl = process.env.COMMANDER_OAUTH_JWKS_URL;
const jwksRequested = oauthJwksUrl !== undefined;
const oauthAuthenticatorNames = oauthConfigNames.filter(
  (key) => key !== 'COMMANDER_OAUTH_AUTHORIZATION_SERVER'
);
const authenticatorRequested = oauthAuthenticatorNames.some(
  (key) => process.env[key] !== undefined
);
const introspectionRequested = [
  'COMMANDER_OAUTH_INTROSPECTION_URL',
  'COMMANDER_OAUTH_SERVICE_TOKEN_FILE',
].some((key) => process.env[key] !== undefined);
if (introspectionRequested && jwksRequested) {
  throw new Error('OAuth cannot combine introspection and JWKS; configure one validation path');
}
if (!jwksRequested && authenticatorRequested && oauthConfigNames.some((key) => !process.env[key])) {
  throw new Error(
    'OAuth requires resource, authorization server, introspection URL, service token file and plane'
  );
}
if (
  jwksRequested &&
  (!oauthJwksUrl ||
    !process.env.COMMANDER_OAUTH_RESOURCE ||
    !process.env.COMMANDER_OAUTH_AUTHORIZATION_SERVER ||
    !process.env.COMMANDER_OAUTH_PLANE)
) {
  throw new Error('OAuth JWKS requires an explicit URL, resource, authorization server and plane');
}
const oauth = introspectionRequested
  ? {
      resource: process.env.COMMANDER_OAUTH_RESOURCE,
      authorizationServer: process.env.COMMANDER_OAUTH_AUTHORIZATION_SERVER,
      introspectionUrl: process.env.COMMANDER_OAUTH_INTROSPECTION_URL,
      serviceToken: loadTokenFile('COMMANDER_OAUTH_SERVICE_TOKEN_FILE'),
      plane: process.env.COMMANDER_OAUTH_PLANE,
      ...(process.env.COMMANDER_OAUTH_INTROSPECTION_CACHE_MS !== undefined && {
        introspectionCacheTtlMs: Number.parseInt(
          process.env.COMMANDER_OAUTH_INTROSPECTION_CACHE_MS,
          10
        ),
      }),
      ...(process.env.COMMANDER_OAUTH_INTROSPECTION_NEGATIVE_CACHE_MS !== undefined && {
        introspectionNegativeCacheTtlMs: Number.parseInt(
          process.env.COMMANDER_OAUTH_INTROSPECTION_NEGATIVE_CACHE_MS,
          10
        ),
      }),
    }
  : oauthJwksUrl
    ? {
        resource: process.env.COMMANDER_OAUTH_RESOURCE,
        authorizationServer: process.env.COMMANDER_OAUTH_AUTHORIZATION_SERVER,
        jwksUrl: oauthJwksUrl,
        plane: process.env.COMMANDER_OAUTH_PLANE,
        ...(process.env.COMMANDER_OAUTH_JWKS_CACHE_MS !== undefined && {
          jwksCacheTtlMs: Number.parseInt(process.env.COMMANDER_OAUTH_JWKS_CACHE_MS, 10),
        }),
      }
    : null;
const routeBearerToken = loadTokenFile('COMMANDER_ROUTE_BEARER_TOKEN_FILE');
const persistDir = process.env.COMMANDER_JOBS_DIR
  ? path.resolve(process.env.COMMANDER_JOBS_DIR)
  : null;
const screenCaptureEnabled = enabled(process.env.COMMANDER_SCREEN_CAPTURE);
const screenRetention = screenRetentionMs(process.env.COMMANDER_SCREEN_RETENTION_MS);
if (screenCaptureEnabled && !incomingBearerToken && !oauth) {
  throw new Error(
    'COMMANDER_SCREEN_CAPTURE requires COMMANDER_BEARER_TOKEN_FILE or OAuth authentication'
  );
}
const screenOutputDir = path.resolve(process.env.COMMANDER_SCREEN_DIR || defaultScreenOutputDir());
const screenPolicy = screenCaptureEnabled
  ? Policy.trusted({
      principal: { id: 'gateway-screen', kind: 'chatgpt' },
      capabilities: ['screen.capture'],
      rateLimits: { screenPerMinute: screenPerMinute(process.env.COMMANDER_SCREEN_PER_MINUTE) },
      budgets: { captureFiles: SCREEN_CAPTURE_MAX_FILES, captureBytes: SCREEN_CAPTURE_MAX_BYTES },
    })
  : null;
const daytonaTargetsEnabled = process.env.COMMANDER_DAYTONA_TARGETS === '1';
const repositoryPolicy = githubRepositoryPolicy();
const grantHelper = process.env.COMMANDER_GITHUB_GRANT_HELPER || '';
const grantBroker = grantHelper
  ? new CommandWorkloadGrantBroker({
      command: grantHelper,
      repositoryPolicy,
      env: grantHelperEnv(),
      ttlSeconds: Number(process.env.COMMANDER_GITHUB_GRANT_TTL_SECONDS || 600),
    })
  : null;
const spaceTargetsEnabled = process.env.COMMANDER_SPACE_TARGETS === '1';
const spaceCommandsEnabled = process.env.COMMANDER_SPACE_COMMANDS === '1';
if (spaceCommandsEnabled && !spaceTargetsEnabled) {
  throw new Error('COMMANDER_SPACE_COMMANDS=1 requires COMMANDER_SPACE_TARGETS=1');
}
// A shared bearer cannot prove that one caller owns a sandbox, so SPACE command
// admission requires OAuth, where the principal id is unique per caller.
if (spaceCommandsEnabled && !oauth) {
  throw new Error(
    'COMMANDER_SPACE_COMMANDS=1 requires OAuth authentication; a shared bearer cannot own a sandbox'
  );
}
const enabledTargetProviders = [];
let targetFabric = daytonaTargetsEnabled
  ? await createDaytonaTargetFabric({ grantBroker, repositoryPolicy })
  : null;
if (daytonaTargetsEnabled) enabledTargetProviders.push('daytona');
if (spaceTargetsEnabled) {
  const spaceProvider = createSpaceSandboxProvider({
    authorizeCommand: spaceCommandsEnabled
      ? async (grant) =>
          grant?.capability === 'sandbox.command' &&
          typeof grant.owner_principal === 'string' &&
          grant.owner_principal.startsWith('oauth:')
      : null,
  });
  if (targetFabric) targetFabric.register(spaceProvider);
  else targetFabric = new TargetFabric({ providers: [spaceProvider], repositoryPolicy });
  enabledTargetProviders.push('space');
}
const remoteRouter = new RemoteDeviceRouter({
  routes: deviceRoutes,
  bearerToken: routeBearerToken,
  deviceRegistry,
  adapterName: 'commander-http',
});

const cliObservability = process.env.POSTHOG_API_KEY
  ? createObservability({
      env: {
        POSTHOG_API_KEY: process.env.POSTHOG_API_KEY,
        ...(process.env.POSTHOG_HOST ? { POSTHOG_HOST: process.env.POSTHOG_HOST } : {}),
      },
    })
  : null;
const cliStartedAt = Date.now();
const cliArgCount = Math.min(process.argv.slice(2).length, 5);
await cliObservability?.start({ emitInitialized: false });

let gateway;
let listening;
try {
  gateway = createGateway({
    deviceId,
    cwd,
    host,
    allowManagedContainerBind,
    ...(fleetHost ? { fleetHost } : {}),
    ...(process.env.COMMANDER_OAUTH_AUTHORIZATION_SERVER
      ? { oauthAuthorizationServer: process.env.COMMANDER_OAUTH_AUTHORIZATION_SERVER }
      : {}),
    port,
    allowedDirectories,
    ...(taskPolicy ? { taskPolicy } : {}),
    remoteRouter,
    bearerToken: incomingBearerToken,
    oauth,
    persistDir,
    screenPolicy,
    screenOutputDir,
    screenRetentionMs: screenRetention,
    targetFabric,
    targetExecutionEnabled: spaceCommandsEnabled,
    appUi: enabled(process.env.COMMANDER_APP_UI),
    appDomain: process.env.COMMANDER_APP_DOMAIN,
    allowedOrigins: process.env.COMMANDER_ALLOWED_ORIGINS
      ? csvConfig(process.env.COMMANDER_ALLOWED_ORIGINS, 'COMMANDER_ALLOWED_ORIGINS')
      : [],
    connectUi: process.env.COMMANDER_CONNECT_UI === '0' ? false : true,
    webTokenEndpoint: process.env.COMMANDER_OAUTH_TOKEN_URL || null,
    webClientId: process.env.COMMANDER_WEB_CLIENT_ID || null,
    webAccountUrl: process.env.COMMANDER_WEB_ACCOUNT_URL || null,
    webConnectionsUrl: process.env.COMMANDER_WEB_CONNECTIONS_URL || null,
    identityProviderLabel: process.env.COMMANDER_IDENTITY_PROVIDER_LABEL || undefined,
  });
  listening = await gateway.listen();
  cliObservability?.capture('cli_command', {
    command: 'gateway-start',
    arg_count: cliArgCount,
    duration_ms: Date.now() - cliStartedAt,
    exit_code: 0,
    success: true,
    os: process.platform,
    node_version: process.version,
  });
} catch (error) {
  cliObservability?.capture('cli_error', {
    command: 'gateway-start',
    error_type: error?.constructor?.name || 'Error',
  });
  cliObservability?.capture('cli_command', {
    command: 'gateway-start',
    arg_count: cliArgCount,
    duration_ms: Date.now() - cliStartedAt,
    exit_code: 1,
    success: false,
    os: process.platform,
    node_version: process.version,
  });
  await cliObservability?.close();
  throw error;
}
console.log(
  JSON.stringify({
    event: 'commander.gateway.ready',
    device_id: deviceId,
    remote_routes: remoteRouter.size,
    auth_required: Boolean(incomingBearerToken || oauth),
    screen_capture_enabled: screenCaptureEnabled,
    screen_retention_ms: screenRetention,
    target_providers: enabledTargetProviders,
    space_command_execution_enabled: spaceCommandsEnabled,
    ...listening,
  })
);

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  try {
    await gateway.close();
  } finally {
    await cliObservability?.close();
    console.log(JSON.stringify({ event: 'commander.gateway.stopped', signal }));
    process.exit(0);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
