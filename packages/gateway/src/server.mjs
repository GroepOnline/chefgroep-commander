import http from 'node:http';
import net from 'node:net';
import { createObservability } from './observability.mjs';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { requireDeviceAddress } from './address.mjs';
import { createGraphRuntime } from '../../graph/src/index.js';
import { bearerAuthorized, configuredBearerToken } from './auth.mjs';
import { DEFAULT_MCP_PROTOCOL_VERSION, negotiateMcpProtocolVersion } from './mcp-version.mjs';
import {
  createOAuthAuthenticator,
  GatewayAuthenticationError,
  OAUTH_SCOPES,
  bearerChallenge,
  requiredOAuthScopes,
  sameGatewayIdentity,
} from './oauth.mjs';
import {
  annotateTool,
  createAppSurface,
  createOperatorWeb,
  operatorSnapshot,
  validateInspectArguments,
  workspaceView,
  WORKSPACE_INSPECT_TOOL,
} from './app-surface.mjs';
import {
  GatewayForwardAuthError,
  adaptRemoteRouterWithGatewayAuth,
  callerAuthenticated,
  gatewayHopDenial,
} from './forward-auth-adapter.mjs';
import { NativeTaskRunner, TaskRunner } from '../../tasks/src/index.js';
import { JobSupervisor } from '../../jobs/src/supervisor.js';
import { IdempotencyConflictError, IdempotencyStore } from '../../jobs/src/idempotency-store.js';
import { LeaseError, LeaseRegistry } from '../../jobs/src/lease-registry.js';
import { WorkspaceError, WorkspaceGuard } from '../../files/src/workspace-guard.js';
import { FileEngine } from '../../files/src/engine.js';
import { FileEngineError } from '../../files/src/errors.js';
import {
  WorkspaceTransactionEngine,
  WorkspaceTransactionError,
} from '../../files/src/workspace-transaction.js';
import { ServiceControlError, SystemdServiceController } from './service-control.mjs';
import { probeNativeCommanderd, runtimeHealthSnapshot } from '../../jobs/src/runtime-health.js';
import { readGatewayReleaseIdentity } from './release-identity.mjs';
import { runWithCommanderdClient } from '../../jobs/src/native-runner.js';
import { CommanderdClient } from '../../jobs/src/commanderd-client.js';
import { Policy, PolicyDeniedError } from '../../policy/src/index.js';
import { AuditConfigError, AuditWriteError } from '../../audit/src/index.js';
import {
  captureScreen,
  defaultScreenOutputDir,
  ScreenCaptureError,
  reconcileScreenshotRetention,
  measureManagedScreenshots,
  TYPED_CAPTURE_CODE_RE,
} from '../../screen/src/index.js';
import {
  createJobLifecycle,
  createRequestIdentity,
  createScreenshotResult,
  decodeScreenshotResult,
  idempotencyIdentity,
  requestFingerprint,
  RequestIdentityError,
  SCREENSHOT_OMIT_REASON,
  sha256hex,
} from '../../protocol/src/index.js';

// Protocol versions the initialize handshake may echo back, newest first.
// '2025-11-25' is the version observed on the real ChatGPT client
// (chefgroep-auth docs/evidence/chatgpt-protocol-proof-2026-09-11.md);
// '2025-06-18' is the previous fixed constant and stays the fallback for
// missing or unknown requests. Remote hops negotiate their own transport
// version independently from the upstream ChatGPT session.
const MAX_BODY = 1_000_000;
export const MAX_MCP_IMAGE_DATA_CHARS = 8 * 1024 * 1024;
export const SCREENSHOT_REMOTE_FORWARD_TIMEOUT_MS = 40_000;
const DEFAULT_SCREEN_RETENTION_MS = 15 * 60_000;
const MAX_SCREEN_RETENTION_MS = 24 * 60 * 60_000;
const DEFAULT_MCP_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_MAX_MCP_SESSIONS = 512;
export const TRUSTED_WEB_CLIENT_ORIGINS = Object.freeze([
  'https://chatgpt.com',
  'https://chat.openai.com',
  'https://gemini.google.com',
  'https://aistudio.google.com',
  'https://claude.ai',
]);
const SCREENSHOT_ERROR_MESSAGES = Object.freeze({
  PORTAL_DENIED: 'desktop portal denied screen capture',
  CANCELLED: 'screen capture was cancelled',
  TIMEOUT: 'screen capture timed out',
  HELPER_NOT_FOUND: 'screen capture helper is not installed',
  HELPER_SPAWN_FAILED: 'screen capture helper failed to start',
  SCREEN_CAPTURE_DISABLED: 'screen capture is disabled on this device',
  SCREEN_CAPTURE_AUTH_REQUIRED: 'screen capture requires gateway bearer authentication',
  SCREEN_CAPTURE_INTEGRITY_FAILED: 'captured image changed before embedding',
  SCREEN_CAPTURE_FAILED: 'screen capture failed',
  INSECURE_OUTPUT_DIR: 'screenshot output directory is not private',
  INVALID_HELPER_RESULT: 'invalid screen capture helper response',
  INVALID_CAPTURE_FORMAT: 'screen capture output is not a PNG',
  INVALID_CAPTURE_FILE: 'screen capture did not produce a file',
  X11_CAPTURE_FAILED: 'X11 screenshot failed',
  NO_X11_DISPLAY: 'no X11 DISPLAY is available',
  OUTPUT_EXISTS: 'screenshot output already exists',
  INVALID_OUTPUT_DIR: 'screenshot output directory is invalid',
  INVALID_FILENAME: 'screenshot filename is invalid',
  INVALID_BACKEND: 'unknown screen-capture backend',
  INVALID_RETENTION: 'invalid screenshot retention window',
  PORTAL_CAPTURE_FAILED: 'XDG portal screenshot failed',
});

const TAILNET = new net.BlockList();
TAILNET.addSubnet('100.64.0.0', 10, 'ipv4');
TAILNET.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

function isLoopback(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function isPublicWildcard(host) {
  return host === '0.0.0.0' || host === '::' || host === '*';
}

/** A bare IPv6 literal needs brackets before it can sit in a URL authority. */
function urlAuthorityHost(host) {
  return host.startsWith('[') || net.isIP(host) !== 6 ? host : `[${host}]`;
}

/** CGNAT 100.64.0.0/10 or Tailscale IPv6 fd7a:115c:a1e0::/48. Not hostnames, wildcards, or IPv4-mapped forms. */
export function isTailnetAddress(host) {
  if (typeof host !== 'string' || host.includes('%') || host.includes('/')) return false;
  const kind = net.isIP(host);
  if (kind === 4) return TAILNET.check(host, 'ipv4');
  if (kind === 6) {
    if (host.includes('.')) return false;
    return TAILNET.check(host, 'ipv6');
  }
  return false;
}

function normalizePeer(address) {
  const value = String(address || '').trim();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  return mapped ? mapped[1] : value;
}

/** `loopback` or `remote`. A tailnet address is remote: it is reachability, not a caller. */
export function classifyGatewayBind(host) {
  return isLoopback(normalizePeer(host)) ? 'loopback' : 'remote';
}

export function isRemoteGatewayBind({ host, fleetHost } = {}) {
  return [host, fleetHost].some((item) => item && classifyGatewayBind(item) === 'remote');
}

/** Anonymous MCP exists only for a loopback listener without configured authentication. */
export function anonymousMcpAllowed(
  bindHost,
  _remoteAddress,
  { bearerConfigured = false, remoteBound = false, oauthConfigured = false } = {}
) {
  if (remoteBound || oauthConfigured) return false;
  if (classifyGatewayBind(bindHost) !== 'loopback') return false;
  return !bearerConfigured;
}

function bindRefused(host) {
  return new Error(`gateway bind refused: ${host} is not loopback (ADR-0006)`);
}

export function assertRemoteBindAuthenticated(bind, mechanisms = {}) {
  const remote = mechanisms.treatBindAsRemote === true || isRemoteGatewayBind(bind);
  if (!remote) return;
  if (mechanisms.bearerToken || mechanisms.authorizationServer || mechanisms.oauth) return;
  const addresses = [bind.host, bind.fleetHost].filter(
    (item) => item && classifyGatewayBind(item) === 'remote'
  );
  const where = addresses.length ? addresses.join(', ') : 'non-loopback listener';
  const error = new Error(
    `gateway bind refused: ${where} requires authentication before listen. Configure a non-empty bearer token or COMMANDER_OAUTH_AUTHORIZATION_SERVER. A network address is not an identity.`
  );
  error.code = 'REMOTE_BIND_AUTH_REQUIRED';
  throw error;
}

/**
 * Loopback, the configured tailnet fleet host, or an explicitly opted-in
 * managed container bind (`0.0.0.0` / `::`, e.g. Cloud Run behind a platform
 * HTTPS ingress). Managed container binds still fail closed in
 * `assertRemoteBindAuthenticated` unless bearer or OAuth auth is configured.
 */
export function resolveGatewayBind(options = {}, env = {}) {
  const fleetHost = String(options.fleetHost ?? env.COMMANDER_FLEET_HOST ?? '').trim();
  const explicit = options.host == null ? '' : String(options.host).trim();
  const allowManagedContainerBind = options.allowManagedContainerBind === true;
  const host = explicit || fleetHost || (allowManagedContainerBind ? '0.0.0.0' : '127.0.0.1');
  if (isPublicWildcard(fleetHost)) throw bindRefused(fleetHost);
  if (allowManagedContainerBind && (host === '0.0.0.0' || host === '::')) {
    return { host, fleetHost };
  }
  if (isPublicWildcard(host)) throw bindRefused(host);
  if (isLoopback(host)) return { host, fleetHost };
  if (fleetHost && host === fleetHost && isTailnetAddress(host)) return { host, fleetHost };
  throw bindRefused(host);
}

function absoluteIssuer(raw) {
  const text = String(raw ?? '').trim();
  if (!text || /\s/.test(text) || text.includes('\\') || text.includes('@')) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.protocol === 'http:') {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!isLoopback(host)) return null;
  }
  if (!text.startsWith(`${url.protocol}//`)) return null;
  return text;
}

export function resolveAuthorizationServer(options = {}, env = {}) {
  if (options.oauthAuthorizationServer != null) {
    return absoluteIssuer(options.oauthAuthorizationServer);
  }
  if (options.oauth?.authorizationServer != null) {
    return absoluteIssuer(options.oauth.authorizationServer);
  }
  return absoluteIssuer(env.COMMANDER_OAUTH_AUTHORIZATION_SERVER);
}

const RESOURCE_HOST_RE =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:]+\])(?::([0-9]{1,5}))?$/;

function protectedResourceUrl(req) {
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  const match = RESOURCE_HOST_RE.exec(host);
  if (!match) return null;
  if (match[1] != null) {
    const port = Number(match[1]);
    if (port < 1 || port > 65535) return null;
  }
  let proto = req.socket?.encrypted ? 'https' : 'http';
  if (isLoopback(normalizePeer(req.socket?.remoteAddress))) {
    const forwarded = req.headers['x-forwarded-proto'];
    if (typeof forwarded === 'string') {
      const first = forwarded.split(',')[0].trim().toLowerCase();
      if (first === 'http' || first === 'https') proto = first;
    }
  }
  let url;
  try {
    url = new URL(`${proto}://${host}/mcp`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== '/mcp' || url.search || url.hash)
    return null;
  if (url.host.toLowerCase() !== host.toLowerCase()) return null;
  return url.href;
}

function normalizeScreenRetentionMs(raw) {
  const value = raw == null ? DEFAULT_SCREEN_RETENTION_MS : Number(raw);
  if (!Number.isInteger(value) || value < 60_000 || value > MAX_SCREEN_RETENTION_MS) {
    throw new Error('screenRetentionMs must be between 60000 and 86400000');
  }
  return value;
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message, data) {
  const err = { jsonrpc: '2.0', id, error: { code, message } };
  if (data !== undefined) err.error.data = data;
  return err;
}

export function mcpImageFits(byteLength) {
  if (!Number.isInteger(byteLength) || byteLength < 0) return false;
  return 4 * Math.ceil(byteLength / 3) <= MAX_MCP_IMAGE_DATA_CHARS;
}

export function mcpImagePayloadFits(content) {
  if (!Array.isArray(content)) return true;
  let sum = 0;
  for (const item of content) {
    if (item?.type === 'image' && typeof item.data === 'string') {
      sum += Buffer.byteLength(item.data, 'utf8');
      if (sum > MAX_MCP_IMAGE_DATA_CHARS) return false;
    }
  }
  return true;
}

function screenshotErrorMessage(code) {
  return SCREENSHOT_ERROR_MESSAGES[code] || SCREENSHOT_ERROR_MESSAGES.SCREEN_CAPTURE_FAILED;
}

function screenshotErrorData(err) {
  const code =
    typeof err?.code === 'string' && TYPED_CAPTURE_CODE_RE.test(err.code)
      ? err.code
      : 'SCREEN_CAPTURE_FAILED';
  const src = err?.details && typeof err.details === 'object' ? err.details : {};
  const details = {};
  if (typeof src.backend === 'string') details.backend = src.backend;
  if (code === 'HELPER_NOT_FOUND') {
    if (typeof src.command === 'string') details.command = src.command;
    if (typeof src.errno === 'string') details.errno = src.errno;
  }
  const data = { code };
  if (Object.keys(details).length) data.details = details;
  return data;
}

function screenshotToolResult(structured, image) {
  const content = [{ type: 'text', text: JSON.stringify(structured) }];
  if (image) content.push({ type: 'image', mimeType: image.mimeType, data: image.data });
  return { content, structuredContent: structured, isError: false };
}

function omitScreenshotImage(result, reason) {
  const structured = {
    ...(result?.structuredContent && typeof result.structuredContent === 'object'
      ? result.structuredContent
      : {}),
    image_included: false,
    image_omit_reason: reason,
  };
  return screenshotToolResult(structured, null);
}

function screenshotAlreadyOmitted(result, reason) {
  const structured = result?.structuredContent;
  const content = Array.isArray(result?.content) ? result.content : [];
  return (
    structured?.image_included === false &&
    structured?.image_omit_reason === reason &&
    !content.some((item) => item?.type === 'image')
  );
}

function applyScreenshotImageCap(result, wantImage) {
  if (!result || typeof result !== 'object') return result;
  if (!wantImage) {
    if (screenshotAlreadyOmitted(result, SCREENSHOT_OMIT_REASON.caller_declined)) return result;
    return omitScreenshotImage(result, SCREENSHOT_OMIT_REASON.caller_declined);
  }
  const content = Array.isArray(result.content) ? result.content : [];
  const payloadOversize = !mcpImagePayloadFits(content);
  const structured =
    result.structuredContent && typeof result.structuredContent === 'object'
      ? result.structuredContent
      : {};
  if (screenshotAlreadyOmitted(result, SCREENSHOT_OMIT_REASON.caller_declined)) return result;
  const claimedOversize = Number.isInteger(structured.bytes) && !mcpImageFits(structured.bytes);
  if (payloadOversize || claimedOversize) {
    if (screenshotAlreadyOmitted(result, SCREENSHOT_OMIT_REASON.encoded_size_cap)) return result;
    return omitScreenshotImage(result, SCREENSHOT_OMIT_REASON.encoded_size_cap);
  }
  return result;
}

function sanitizeForwardedScreenshot(id, body, args) {
  if (!body || typeof body !== 'object') {
    return jsonRpcError(id, -32006, screenshotErrorMessage('SCREEN_CAPTURE_FAILED'), {
      code: 'SCREEN_CAPTURE_FAILED',
    });
  }
  if (body.error) {
    const typed =
      typeof body.error.data?.code === 'string' ? body.error.data.code : 'SCREEN_CAPTURE_FAILED';
    const rpc = body.error.code;
    if (rpc === -32003 || typed === 'POLICY_DENIED') {
      return jsonRpcError(id, -32003, 'screen capture denied by policy', { code: 'POLICY_DENIED' });
    }
    if (rpc === -32005 || typed === 'SCREEN_CAPTURE_DISABLED') {
      return jsonRpcError(id, -32005, screenshotErrorMessage('SCREEN_CAPTURE_DISABLED'), {
        code: 'SCREEN_CAPTURE_DISABLED',
      });
    }
    if (rpc === -32007 || typed === 'SCREEN_CAPTURE_AUTH_REQUIRED') {
      return jsonRpcError(id, -32007, screenshotErrorMessage('SCREEN_CAPTURE_AUTH_REQUIRED'), {
        code: 'SCREEN_CAPTURE_AUTH_REQUIRED',
      });
    }
    const code = TYPED_CAPTURE_CODE_RE.test(typed) ? typed : 'SCREEN_CAPTURE_FAILED';
    return jsonRpcError(id, -32006, screenshotErrorMessage(code), { code });
  }
  if (body.result) {
    try {
      const result = {
        ...body.result,
        structuredContent: decodeScreenshotResult(body.result.structuredContent),
      };
      return jsonRpcResult(id, applyScreenshotImageCap(result, args?.include_image !== false));
    } catch {
      return jsonRpcError(id, -32006, screenshotErrorMessage('SCREEN_CAPTURE_FAILED'), {
        code: 'SCREEN_CAPTURE_FAILED',
      });
    }
  }
  return body;
}

const FORWARD_SANITIZERS = Object.freeze({
  'machine.screenshot': sanitizeForwardedScreenshot,
});

function parseMcpHost(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader) return null;
  try {
    const url = new URL(`http://${hostHeader}/`);
    if (
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.host.toLowerCase() !== hostHeader.toLowerCase()
    )
      return null;
    return url;
  } catch {
    return null;
  }
}

export function parseAllowedOrigins(raw) {
  if (raw == null) return [];
  const items = Array.isArray(raw) ? raw : String(raw).split(',');
  const out = [];
  for (const item of items) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed) continue;
    let url;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(`Invalid allowed origin: ${trimmed}`);
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.origin !== trimmed
    ) {
      throw new Error(
        `Allowed origin must be a bare HTTPS origin without credentials, path, query or fragment: ${trimmed}`
      );
    }
    if (!out.includes(url.origin)) out.push(url.origin);
  }
  return out;
}

/**
 * Browser Origin is an extra CSRF/DNS-rebinding boundary, not a substitute for MCP
 * authentication. Non-browser clients can omit Origin. An anonymous loopback
 * gateway must also reject non-loopback Host authorities even without Origin.
 */
export function mcpBrowserOriginAllowed(
  origin,
  hostHeader,
  { anonymousLoopback = false, allowedOrigins = [] } = {}
) {
  const requestHost = parseMcpHost(hostHeader);
  if (
    anonymousLoopback &&
    (!requestHost || !isLoopback(requestHost.hostname.replace(/^\[|\]$/g, '')))
  )
    return false;
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  if (TRUSTED_WEB_CLIENT_ORIGINS.includes(origin) || allowedOrigins.includes(origin)) return true;
  if (!requestHost) return false;
  try {
    const browser = new URL(origin);
    if (browser.origin !== origin || browser.host.toLowerCase() !== requestHost.host.toLowerCase())
      return false;
    const local = isLoopback(browser.hostname.replace(/^\[|\]$/g, ''));
    return (
      (browser.protocol === 'http:' && local) ||
      (!anonymousLoopback && browser.protocol === 'https:')
    );
  } catch {
    return false;
  }
}

function corsHeaders(origin, hostHeader, { anonymousLoopback = false, allowedOrigins = [] } = {}) {
  const base = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Authorization',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
  };
  if (
    typeof origin === 'string' &&
    origin.length > 0 &&
    mcpBrowserOriginAllowed(origin, hostHeader, { anonymousLoopback, allowedOrigins })
  ) {
    return {
      'Access-Control-Allow-Origin': origin,
      ...base,
    };
  }
  return base;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * SPACE ownership needs a per-caller identity. The static gateway bearer is one
 * shared secret for every holder, so it can never prove that a caller owns a
 * sandbox; only an OAuth principal, whose id is unique per caller, can. Anonymous
 * and static-bearer callers therefore fail closed for SPACE.
 */
function spaceCallerIdentity(identity) {
  if (identity?.kind !== 'oauth') return null;
  const principalId = identity?.principal?.id;
  if (typeof principalId !== 'string' || !principalId) return null;
  return Object.freeze({
    principalId,
    owner: spaceOwnerPrincipal(principalId),
  });
}

/**
 * The SPACE owner string is a bounded, whitespace-free projection of the caller
 * principal. The raw principal id is not a safe owner: it can exceed the owner
 * bound or contain whitespace, and it would leak the caller subject into SPACE
 * metadata. The projection stays stable per principal, so ownership checks and
 * idempotency keys keep working.
 */
function spaceOwnerPrincipal(principalId) {
  return (
    'oauth:' +
    crypto
      .createHash('sha256')
      .update('commander-space-owner-v1\0' + principalId)
      .digest('hex')
  );
}

function toolsList({ targetFabric = null, targetExecutionEnabled = false } = {}) {
  const tools = [
    {
      name: 'machine.devices',
      description:
        'Discover device IDs known to this central Commander gateway. Read-only: reports route and last known health without probing hosts or selecting an execution target. The user must explicitly choose device_id for subsequent operations.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'machine.run',
      description:
        'Run a command on an explicit Commander device. Requires device_id. Returns a structured envelope (not raw terminal dump). PID is not a route key.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          session_id: { type: 'string' },
          executable: {
            type: 'string',
            description:
              'Typed executable path/name. Preferred control-contract v2 execution path.',
          },
          argv: {
            type: 'array',
            items: { type: 'string' },
            description: 'Literal argv; no shell expansion.',
          },
          stdin: { type: 'string', description: 'Optional stdin written after spawn.' },
          env_overlay: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Explicit child environment overlay; policy sealing still applies.',
          },
          command: {
            type: 'string',
            description:
              'Legacy shell command. For explicit v2 shell use execution_mode=shell and process.shell capability.',
          },
          execution_mode: { type: 'string', enum: ['exec', 'shell'] },
          wait: { type: 'string', enum: ['exit'], default: 'exit' },
          timeout_ms: { type: 'number' },
          request_id: { type: 'string', description: 'Stable request identity for safe retries.' },
          trace_id: { type: 'string', description: 'Optional distributed trace identity.' },
          idempotency_key: {
            type: 'string',
            description: 'Semantic retry key; reuse with different arguments fails closed.',
          },
          parent_request_id: { type: 'string', description: 'Optional parent request identity.' },
          audit_correlation_id: {
            type: 'string',
            description: 'Optional cross-system audit correlation identity.',
          },
        },
        required: ['device_id'],
      },
    },
    {
      name: 'machine.job',
      description:
        'Inspect and control a Commander job through one typed lifecycle surface. Actions: get, list, input, cancel.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          session_id: { type: 'string' },
          job_id: { type: 'string' },
          action: { type: 'string', enum: ['get', 'list', 'input', 'cancel'], default: 'get' },
          input: { type: 'string' },
        },
        required: ['device_id'],
      },
    },
    {
      name: 'machine.lease',
      description:
        'Acquire, inspect, renew or release one finite owner lease for an existing Commander session or job.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          action: { type: 'string', enum: ['get', 'acquire', 'renew', 'release'], default: 'get' },
          resource_type: { type: 'string', enum: ['session', 'job'] },
          resource_id: { type: 'string' },
          owner_id: { type: 'string' },
          lease_id: { type: 'string' },
          ttl_ms: { type: 'integer', minimum: 1, maximum: 86400000 },
        },
        required: ['device_id', 'resource_type', 'resource_id'],
      },
    },
    {
      name: 'machine.workspace',
      description:
        'Identify and lease one git workspace. Mutating callers assert both owner lease and expected git fingerprint; stale state fails WORKSPACE_CHANGED.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          action: {
            type: 'string',
            enum: [
              'identify',
              'inspect',
              'claim',
              'renew',
              'assert',
              'release',
              'read',
              'list',
              'search',
              'patch',
              'snapshot',
              'revert',
            ],
            default: 'identify',
          },
          root: { type: 'string' },
          owner_id: { type: 'string' },
          lease_id: { type: 'string' },
          ttl_ms: { type: 'integer', minimum: 1, maximum: 86400000 },
          expected_fingerprint: { type: 'string', pattern: '^[0-9a-f]{64}$' },
          path: { type: 'string', description: 'Repo-relative path for read/list/patch.' },
          paths: { type: 'array', items: { type: 'string' }, maxItems: 100 },
          query: { type: 'string', maxLength: 500 },
          ignore_case: { type: 'boolean', default: false },
          max_results: { type: 'integer', minimum: 1, maximum: 500 },
          max_bytes: { type: 'integer', minimum: 1, maximum: 1048576 },
          max_entries: { type: 'integer', minimum: 1, maximum: 1000 },
          old_string: { type: 'string' },
          new_string: { type: 'string' },
          expected_count: { type: 'integer', minimum: 1 },
          expected_hash: { type: 'string' },
          snapshot_id: { type: 'string', pattern: '^snap_[0-9a-f]{32}$' },
          dry_run: { type: 'boolean', default: false },
        },
        required: ['device_id', 'root'],
      },
    },
    {
      name: 'machine.service',
      description:
        'Capability-gated systemd user/system service status or mutation. Mutating actions plan by default and require apply=true to execute.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          action: {
            type: 'string',
            enum: ['status', 'start', 'stop', 'restart', 'enable', 'disable'],
            default: 'status',
          },
          scope: { type: 'string', enum: ['user', 'system'], default: 'user' },
          unit: { type: 'string' },
          apply: { type: 'boolean', default: false },
        },
        required: ['device_id', 'unit'],
      },
    },
    {
      name: 'machine.screenshot',
      description:
        'Capture the active desktop on an explicit Commander device. Requires a human XDG Desktop Portal grant on Wayland. interactive true asks the portal for interactive selection; default false captures the active desktop. Returns Commander protocol PNG metadata, a device-local file_ref.path, and a non-fetchable sha256 blob_ref. A typed MCP image is included only when its base64 data is at most 8 MiB; otherwise image_omit_reason is encoded_size_cap or caller_declined.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          interactive: { type: 'boolean', default: false },
          include_image: { type: 'boolean', default: true },
        },
        required: ['device_id'],
      },
    },
    {
      name: 'machine.task',
      description:
        'Run or control one bounded Cursor, Codex, or Cline task through the first-party Commander task/job/policy runtime.',
      inputSchema: {
        type: 'object',
        properties: {
          device_id: { type: 'string' },
          action: { type: 'string', enum: ['run', 'start', 'status', 'cancel'], default: 'run' },
          task_id: { type: 'string' },
          agent_type: { type: 'string', enum: ['cursor', 'codex', 'cline'] },
          prompt: { type: 'string', maxLength: 20000 },
          cwd: { type: 'string' },
          timeout_ms: { type: 'integer', minimum: 1 },
        },
        required: ['device_id'],
      },
    },
  ];
  if (targetFabric) {
    tools.push({
      name: 'target.prepare',
      description:
        'Prepare an ephemeral Commander target through a provider-neutral fabric. Provider credentials are not accepted; pass only opaque secret_refs.',
      inputSchema: {
        type: 'object',
        properties: {
          request_id: { type: 'string' },
          provider: { type: 'string' },
          profile: { type: 'string' },
          name: { type: 'string' },
          ttl_minutes: { type: 'integer', minimum: 1, maximum: 1440 },
          disposable: { type: 'boolean' },
          labels: { type: 'object', additionalProperties: { type: 'string' } },
          workspace: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              mode: { type: 'string', enum: ['700', '750', '755'] },
              repo_url: { type: 'string' },
              branch: { type: 'string' },
              depth: { type: 'integer', minimum: 1, maximum: 100 },
            },
            required: ['path'],
          },
          bootstrap: {
            type: 'object',
            properties: { artifact_ref: { type: 'string' } },
            required: ['artifact_ref'],
            additionalProperties: false,
          },
          secret_refs: { type: 'array', items: { type: 'string' } },
        },
        required: ['request_id', 'provider', 'profile', 'name'],
      },
    });
  }
  if (targetExecutionEnabled) {
    tools.push({
      name: 'target.execute',
      description:
        'Execute one bounded command in an already-created, caller-owned disposable SPACE target. Requires authenticated Commander identity and explicit operator command admission; never runs on enrolled devices.',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object', description: 'Unchanged target.prepare receipt.' },
          request_id: { type: 'string', maxLength: 128 },
          command: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 32 },
          cwd: { type: 'string' },
          timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 },
        },
        required: ['target', 'request_id', 'command'],
        additionalProperties: false,
      },
    });
  }
  return { tools: tools.map(annotateTool) };
}

export function createGateway(options) {
  const deviceId = options.deviceId;
  if (!deviceId) throw new Error('createGateway requires deviceId');
  const graphRuntime = createGraphRuntime({ host: 'gateway' });
  const cwd = options.cwd;
  const { host, fleetHost } = resolveGatewayBind(options, options.env);
  const authorizationServer = resolveAuthorizationServer(options, options.env);
  const bearerToken = configuredBearerToken(options.bearerToken);
  const oauth = options.oauth ? createOAuthAuthenticator(options.oauth) : null;
  const treatBindAsRemote = options.treatBindAsRemote === true;
  assertRemoteBindAuthenticated(
    { host, fleetHost },
    {
      bearerToken,
      authorizationServer,
      oauth,
      treatBindAsRemote,
    }
  );
  const remoteBound = treatBindAsRemote || isRemoteGatewayBind({ host, fleetHost });
  const authConfigured = Boolean(bearerToken || oauth || remoteBound);
  const targetExecutionEnabled = options.targetExecutionEnabled === true;
  // SPACE command admission needs a per-caller identity. A shared bearer is one
  // secret for every holder, so it cannot carry sandbox ownership.
  if (
    targetExecutionEnabled &&
    (!options.targetFabric || typeof options.targetFabric.executeCommand !== 'function' || !oauth)
  ) {
    throw new Error(
      'target.execute requires an OAuth-authenticated gateway and an admitted target executor'
    );
  }
  const staticIdentity = Object.freeze({
    kind: 'static',
    sub: 'gateway-bearer',
    plane: 'local',
    principal: Object.freeze({ id: 'static:gateway-bearer', kind: 'service' }),
  });
  const anonymousIdentity = Object.freeze({
    kind: 'anonymous',
    sub: 'gateway-loopback',
    plane: 'local',
  });
  const appSurface =
    options.appUi === true
      ? createAppSurface({ bearerToken, authConfigured, domain: options.appDomain })
      : null;
  const operatorWeb =
    options.connectUi === false
      ? null
      : createOperatorWeb({
          oauth,
          authorizationServer,
          resource: oauth?.resource ?? null,
          fetchImpl: options.webFetchImpl ?? options.oauth?.fetchImpl ?? fetch,
          tokenEndpoint: options.webTokenEndpoint ?? options.oauth?.tokenEndpoint ?? null,
          identityProviderLabel: options.identityProviderLabel,
          appDomain: options.appDomain,
          clientId: options.webClientId,
          accountUrl: options.webAccountUrl,
          connectionsUrl: options.webConnectionsUrl,
        });
  const port = Number.isInteger(options.port) && options.port >= 0 ? options.port : 0;

  const taskAllowedDirectories = Array.isArray(options.allowedDirectories)
    ? [...options.allowedDirectories]
    : cwd
      ? [cwd]
      : [];
  const taskPolicy =
    options.taskPolicy ||
    Policy.forMcp({
      principal: { id: 'gateway-machine-task', kind: 'chatgpt' },
      allowedDirectories: taskAllowedDirectories,
      budgets: options.taskBudgets,
    });
  let runtimeStartupError = false;
  let taskSupervisor = options.taskSupervisor || null;
  if (!taskSupervisor) {
    try {
      taskSupervisor = new JobSupervisor({
        device_id: deviceId,
        host: deviceId,
        policy: taskPolicy,
        persistDir: options.persistDir,
      });
    } catch {
      // Keep diagnostics alive without mutating broken persistence. Local
      // execution remains fail-closed until persistent state is repaired.
      runtimeStartupError = true;
      taskSupervisor = new JobSupervisor({
        device_id: deviceId,
        host: deviceId,
        policy: taskPolicy,
        persistDir: null,
      });
    }
  }
  const nativeCommanderdPath =
    options.nativeCommanderdPath || process.env.COMMANDER_COMMANDERD_BIN || null;
  const releaseIdentity = readGatewayReleaseIdentity(import.meta.url, nativeCommanderdPath);
  const nativeCommanderdProbe = nativeCommanderdPath
    ? probeNativeCommanderd(nativeCommanderdPath)
    : null;
  const nativeTaskStatePath =
    options.nativeTaskStatePath ||
    (options.persistDir ? path.join(options.persistDir, 'native-tasks-runtime.json') : null);
  const nativeRunStatePath =
    options.nativeRunStatePath ||
    (options.persistDir ? path.join(options.persistDir, 'native-run-runtime.json') : null);
  const nativeRunClient =
    options.nativeRunClient ||
    (nativeCommanderdPath && nativeRunStatePath
      ? new CommanderdClient({
          commanderdPath: nativeCommanderdPath,
          statePath: nativeRunStatePath,
          deviceId,
        })
      : null);
  const taskRunner =
    options.taskRunner ||
    (nativeCommanderdPath && nativeTaskStatePath
      ? new NativeTaskRunner({
          supervisor: taskSupervisor,
          binaries: options.agentBinaries || {},
          commanderdPath: nativeCommanderdPath,
          statePath: nativeTaskStatePath,
        })
      : new TaskRunner({ supervisor: taskSupervisor, binaries: options.agentBinaries || {} }));
  const idempotencyStore =
    options.idempotencyStore ||
    new IdempotencyStore({
      filePath: options.persistDir ? path.join(options.persistDir, 'idempotency.json') : null,
      ...(options.idempotencyTtlMs == null ? {} : { ttlMs: options.idempotencyTtlMs }),
      ...(options.idempotencyMaxEntries == null
        ? {}
        : { maxEntries: options.idempotencyMaxEntries }),
    });
  const leaseRegistry =
    options.leaseRegistry ||
    new LeaseRegistry({
      filePath: options.persistDir ? path.join(options.persistDir, 'control-leases.json') : null,
      ...(options.leaseTtlMs == null ? {} : { defaultTtlMs: options.leaseTtlMs }),
      ...(options.leaseMaxEntries == null ? {} : { maxEntries: options.leaseMaxEntries }),
    });
  const workspaceGuard = options.workspaceGuard || new WorkspaceGuard({ leases: leaseRegistry });
  const workspaceSnapshotDir =
    options.workspaceSnapshotDir ||
    (options.persistDir ? path.join(options.persistDir, 'workspace-snapshots') : null);
  const workspaceFileEngine =
    options.workspaceFileEngine ||
    (workspaceSnapshotDir
      ? new FileEngine({
          allowedDirectories: taskAllowedDirectories,
          snapshotDir: workspaceSnapshotDir,
          cwd: cwd || process.cwd(),
          policy: taskPolicy,
        })
      : null);
  const workspaceTransactions =
    options.workspaceTransactions ||
    (workspaceFileEngine
      ? new WorkspaceTransactionEngine({ fileEngine: workspaceFileEngine, workspaceGuard })
      : null);
  const serviceController =
    options.serviceController ||
    new SystemdServiceController({
      policy: taskPolicy,
      ...(options.systemctlPath ? { systemctlPath: options.systemctlPath } : {}),
      ...(options.serviceTimeoutMs == null ? {} : { timeoutMs: options.serviceTimeoutMs }),
    });
  const screenRequireAuth = options.screenRequireAuth !== false;
  // Hop authentication is per caller identity, so the router is adapted inside
  // handleRpc rather than once at construction from "a bearer is configured".
  const remoteRouter = options.remoteRouter || null;
  const targetFabric = options.targetFabric || null;
  const screenCapture = options.screenCapture || captureScreen;
  const measureScreenshots = options.measureScreenshots || measureManagedScreenshots;
  const screenPolicy = options.screenPolicy || null;
  const screenEnvironment = options.screenEnvironment || process.env;
  const screenOutputDir = options.screenOutputDir || defaultScreenOutputDir(screenEnvironment);
  const screenRetentionMs = normalizeScreenRetentionMs(options.screenRetentionMs);
  const screenshotExpiryTimers = new Map();
  let captureGate = Promise.resolve();

  function serializeCapture(work) {
    const run = captureGate.then(work, work);
    captureGate = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  function clearScreenshotExpiry(filePath) {
    const timer = screenshotExpiryTimers.get(filePath);
    if (!timer) return;
    clearTimeout(timer);
    screenshotExpiryTimers.delete(filePath);
  }

  function armScreenshotExpiry(filePath, delayMs) {
    clearScreenshotExpiry(filePath);
    if (!(delayMs > 0)) {
      fs.unlink(filePath).catch(() => {});
      return;
    }
    const timer = setTimeout(() => {
      screenshotExpiryTimers.delete(filePath);
      fs.unlink(filePath).catch(() => {});
    }, delayMs);
    timer.unref?.();
    screenshotExpiryTimers.set(filePath, timer);
  }

  async function reconcileScreenshotExpiry() {
    if (!screenPolicy || !screenOutputDir) return;
    const rec = await reconcileScreenshotRetention(screenOutputDir, {
      olderThanMs: screenRetentionMs,
    });
    for (const item of rec.live) armScreenshotExpiry(item.path, item.remainingMs);
  }

  const mcpSessions = new Map();
  const sseStreams = new Map();
  const sseStreamsBySession = new Map();
  let runtimeClosing;
  const allowedOrigins = parseAllowedOrigins(options.allowedOrigins);
  const mcpSessionTtlMs =
    Number.isInteger(options.mcpSessionTtlMs) && options.mcpSessionTtlMs > 0
      ? options.mcpSessionTtlMs
      : DEFAULT_MCP_SESSION_TTL_MS;
  const maxMcpSessions =
    Number.isInteger(options.maxMcpSessions) && options.maxMcpSessions > 0
      ? options.maxMcpSessions
      : DEFAULT_MAX_MCP_SESSIONS;
  const sessionNow = typeof options.now === 'function' ? options.now : Date.now;

  function trackSseStream(stream, sessionId) {
    sseStreams.set(stream, sessionId);
    if (sessionId !== null && sessionId !== undefined) {
      let streams = sseStreamsBySession.get(sessionId);
      if (!streams) {
        streams = new Set();
        sseStreamsBySession.set(sessionId, streams);
      }
      streams.add(stream);
    }
  }

  function untrackSseStream(stream) {
    const sessionId = sseStreams.get(stream);
    sseStreams.delete(stream);
    if (sessionId !== null && sessionId !== undefined) {
      const streams = sseStreamsBySession.get(sessionId);
      if (streams) {
        streams.delete(stream);
        if (streams.size === 0) sseStreamsBySession.delete(sessionId);
      }
    }
  }

  function evictSession(sessionId) {
    if (sessionId === null || sessionId === undefined) return;
    mcpSessions.delete(sessionId);
    const streams = sseStreamsBySession.get(sessionId);
    if (!streams) return;
    sseStreamsBySession.delete(sessionId);
    for (const stream of streams) {
      sseStreams.delete(stream);
      try {
        stream.end();
      } catch {
        /* ignore */
      }
    }
  }

  function pruneMcpSessions(nowMs = sessionNow()) {
    for (const [sid, session] of mcpSessions) {
      const last = session.lastSeen ?? session.created ?? 0;
      if (nowMs - last >= mcpSessionTtlMs) evictSession(sid);
    }
    while (mcpSessions.size >= maxMcpSessions) {
      const oldest = mcpSessions.keys().next().value;
      if (oldest === undefined) break;
      evictSession(oldest);
    }
  }

  function requestMeta(identity, fromCache, cacheRedacted = false) {
    return {
      request_id: identity.request_id,
      trace_id: identity.trace_id,
      idempotency_key: identity.idempotency_key,
      parent_request_id: identity.parent_request_id,
      audit_correlation_id: identity.audit_correlation_id,
      from_cache: fromCache,
      cache_redacted: cacheRedacted,
    };
  }

  function withRequestMeta(result, identity, fromCache, cacheRedacted = false) {
    return {
      ...result,
      _meta: {
        ...(result?._meta && typeof result._meta === 'object' ? result._meta : {}),
        request_identity: requestMeta(identity, fromCache, cacheRedacted),
      },
    };
  }

  function lifecycleFromNodeJob(job) {
    return createJobLifecycle({
      device_id: job.device_id,
      session_id: job.session_id,
      job_id: job.job_id,
      state: job.timeoutKilled ? 'timeout' : job.state,
      pid: job.pid,
      exit_code: job.exitCode,
      signal: job.signal,
      stdout_cursor: job.ring?.stdoutCursor,
      stderr_cursor: job.ring?.stderrCursor,
      created_at:
        job.created_at ||
        (Number.isInteger(job.started) ? new Date(job.started).toISOString() : null),
      updated_at: job.exited ? new Date().toISOString() : null,
      owner: 'commanderd-node',
    });
  }

  function lifecycleFromNativeRecord(record) {
    return createJobLifecycle({
      device_id: deviceId,
      session_id: record.session_id,
      job_id: record.job_id,
      state: record.state,
      pid: record.pid,
      exit_code: record.exit_code,
      signal: record.signal,
      updated_at: Number.isFinite(record.updated_at_ms)
        ? new Date(record.updated_at_ms).toISOString()
        : null,
      owner: record.runtime_owner || 'commanderd',
    });
  }

  function lifecycleFromNativeSnapshot(snapshot) {
    return createJobLifecycle({
      ...snapshot,
      owner: 'commanderd',
    });
  }

  function jobToolResult(value) {
    return {
      content: [{ type: 'text', text: JSON.stringify(value) }],
      structuredContent: value,
      isError: false,
    };
  }

  async function handleRpc(msg, session, identity = anonymousIdentity) {
    const requestPolicy = taskPolicy.lease(
      identity.principal ? { principal: identity.principal } : {}
    );
    const requestScreenPolicy = screenPolicy?.lease(
      identity.principal ? { principal: identity.principal } : {}
    );
    const requestWorkspaceTransactions =
      identity.principal && !options.workspaceTransactions && workspaceFileEngine
        ? new WorkspaceTransactionEngine({
            fileEngine: workspaceFileEngine.withPolicy(
              workspaceFileEngine.policy.lease({ principal: identity.principal })
            ),
            workspaceGuard,
          })
        : workspaceTransactions;
    // Bind hop authorization from HTTP identity before JSON-RPC method/name
    // dispatch. Caller-controlled method/params.name must not dominate the
    // authorization calls (CWE-807 / CodeQL js/user-controlled-bypass).
    const hopAuth = { requireAuth: screenRequireAuth, identity };
    const hopRouter = adaptRemoteRouterWithGatewayAuth(remoteRouter, hopAuth);
    const authenticatedCaller = callerAuthenticated(identity);
    const hopDenied = gatewayHopDenial(msg, hopAuth);
    const { id, method, params } = msg;
    if (method === 'initialize') {
      return jsonRpcResult(id, {
        protocolVersion: negotiateMcpProtocolVersion(params?.protocolVersion),
        capabilities: {
          tools: { listChanged: false },
          ...(appSurface ? { resources: { listChanged: false } } : {}),
        },
        serverInfo: {
          name: 'chefgroep-commander-gateway',
          version: releaseIdentity?.version ?? '0.0.0',
        },
        instructions:
          'ChefGroep Commander. Use machine.devices to discover known device IDs, then ask the user to select an explicit device_id for execution. A configured route is not proof of reachability. Treat structuredContent as protocol truth; never scrape content text for PID, status, or addresses. This central gateway can route multiple devices; MCP clients (ChatGPT, Gemini, Claude, Antigravity, Cursor, Codex, etc.) do not connect directly to any fleet host.',
      });
    }
    if (method === 'notifications/initialized' || method === 'initialized') {
      return { notification: true };
    }
    if (method === 'ping') {
      return jsonRpcResult(id, {});
    }
    if (method === 'tools/list') {
      const catalog = toolsList({ targetFabric, targetExecutionEnabled });
      if (appSurface) {
        catalog.tools = catalog.tools.map((tool) =>
          tool.name === 'machine.devices' && appSurface.devicesMeta
            ? { ...tool, _meta: { ...(tool._meta || {}), ...appSurface.devicesMeta } }
            : tool
        );
        catalog.tools.push(appSurface.tool);
      }
      if (oauth) {
        catalog.tools = catalog.tools.map((tool) => {
          // Mixed-action tools conservatively request execute too. Per-call
          // authorization still uses the exact action in requiredOAuthScopes.
          const securitySchemes = [
            {
              type: 'oauth2',
              scopes:
                tool.annotations?.readOnlyHint === true ? ['commander:read'] : [...OAUTH_SCOPES],
            },
          ];
          return {
            ...tool,
            securitySchemes,
            _meta: { ...tool._meta, securitySchemes },
          };
        });
      }
      return jsonRpcResult(id, catalog);
    }
    if (appSurface && method === 'resources/list') {
      if (params?.cursor != null)
        return jsonRpcError(id, -32602, 'Resource cursor is not supported');
      return jsonRpcResult(id, { resources: appSurface.resources });
    }
    if (appSurface && method === 'resources/templates/list') {
      return jsonRpcResult(id, { resourceTemplates: [] });
    }
    if (appSurface && method === 'resources/read') {
      const resource = appSurface.read(params?.uri);
      return resource
        ? jsonRpcResult(id, resource)
        : jsonRpcError(id, -32002, 'Resource not found');
    }
    if (appSurface && method === 'tools/call' && params?.name === WORKSPACE_INSPECT_TOOL) {
      const args = params.arguments;
      if (!validateInspectArguments(args))
        return jsonRpcError(
          id,
          -32602,
          'Only device_id and root are accepted by the read-only inspector'
        );
      const requestedDeviceId = args.device_id.trim();
      const reply = await handleRpc(
        {
          ...msg,
          params: {
            name: 'machine.workspace',
            arguments: { device_id: requestedDeviceId, root: args.root, action: 'inspect' },
          },
        },
        session,
        identity
      );
      if (reply.error) return reply;
      if (reply.result?.isError === true) {
        return jsonRpcResult(id, {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Workspace inspection failed. Check the selected device and access.',
            },
          ],
        });
      }
      const view = workspaceView(reply.result?.structuredContent?.workspace, requestedDeviceId);
      if (!view) return jsonRpcError(id, -32002, 'Invalid workspace identity response');
      return jsonRpcResult(id, {
        structuredContent: view,
        content: [
          {
            type: 'text',
            text: `Workspace ${view.workspace.root} on ${view.device_id}: ${view.workspace.dirty ? 'uncommitted changes' : 'clean'}.`,
          },
        ],
        isError: false,
      });
    }
    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments || {};
      if (name === 'target.prepare') {
        if (!targetFabric) return jsonRpcError(id, -32601, `Unknown tool: ${name}`);
        // Match the fabric's own provider normalization (trimmed text), so a padded
        // provider such as " space" cannot skip caller binding yet still reach SPACE.
        const spaceTarget = typeof args.provider === 'string' && args.provider.trim() === 'space';
        const spaceCaller = spaceTarget ? spaceCallerIdentity(identity) : null;
        if (spaceTarget && !spaceCaller) {
          return jsonRpcError(
            id,
            -32007,
            'SPACE targets require a per-caller OAuth identity; a shared bearer cannot own a sandbox',
            { code: 'SPACE_AUTH_REQUIRED' }
          );
        }
        if (
          spaceTarget &&
          [args.owner_principal, args.principal_id].some(
            (principal) => principal != null && principal !== spaceCaller.principalId
          )
        ) {
          return jsonRpcError(id, -32003, 'SPACE ownership is bound to the authenticated caller', {
            code: 'POLICY_DENIED',
          });
        }
        try {
          const input = spaceTarget
            ? { ...args, owner_principal: spaceCaller.owner, principal_id: spaceCaller.owner }
            : args;
          const target = await targetFabric.prepare(input);
          return jsonRpcResult(id, {
            content: [{ type: 'text', text: JSON.stringify(target) }],
            structuredContent: target,
            isError: false,
          });
        } catch (err) {
          const policyDenied = err?.name === 'TargetPolicyError';
          return jsonRpcError(
            id,
            policyDenied ? -32003 : -32602,
            policyDenied
              ? 'SPACE target rejected by target policy'
              : 'SPACE target preparation failed; inspect target before retrying',
            {
              code: policyDenied
                ? 'POLICY_DENIED'
                : typeof err?.code === 'string'
                  ? err.code
                  : 'SPACE_TARGET_FAILED',
            }
          );
        }
      }
      if (name === 'target.execute') {
        if (!targetExecutionEnabled) return jsonRpcError(id, -32601, `Unknown tool: ${name}`);
        const spaceCaller = spaceCallerIdentity(identity);
        if (!spaceCaller) {
          return jsonRpcError(
            id,
            -32007,
            'SPACE commands require a per-caller OAuth identity; a shared bearer cannot own a sandbox',
            { code: 'SPACE_AUTH_REQUIRED' }
          );
        }
        if (
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args) ||
          Object.keys(args).some(
            (key) => !['target', 'request_id', 'command', 'cwd', 'timeout_ms'].includes(key)
          ) ||
          args.target?.provider !== 'space' ||
          args.target?.evidence?.owner_principal !== spaceCaller.owner
        ) {
          return jsonRpcError(id, -32003, 'SPACE target identity or owner does not match caller', {
            code: 'POLICY_DENIED',
          });
        }
        try {
          const result = await targetFabric.executeCommand(args.target, {
            command: args.command,
            cwd: args.cwd,
            timeout_ms: args.timeout_ms,
            request_id: args.request_id,
            owner_principal: spaceCaller.owner,
          });
          if (result?.verified !== true || result.exit_code !== 0) {
            return jsonRpcError(id, -32002, 'SPACE command completion could not be verified', {
              code: 'SPACE_EXECUTION_UNVERIFIED',
            });
          }
          return jsonRpcResult(id, {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
            isError: false,
          });
        } catch (err) {
          return jsonRpcError(
            id,
            err?.name === 'TargetPolicyError' ? -32003 : -32002,
            err?.name === 'TargetPolicyError'
              ? 'SPACE command rejected by target policy'
              : 'SPACE command failed; inspect session before retrying',
            {
              code: typeof err?.code === 'string' ? err.code : 'SPACE_COMMAND_FAILED',
              ...(Number.isInteger(err?.exitCode) ? { exit_code: err.exitCode } : {}),
            }
          );
        }
      }
      if (name === 'machine.devices') {
        if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
          return jsonRpcError(id, -32602, 'machine.devices does not accept arguments');
        }
        const runtime = runtimeHealthSnapshot({
          deviceId,
          persistDir: options.persistDir || null,
          nativeCommanderdPath,
          startupError: runtimeStartupError,
          nativeProbe: nativeCommanderdProbe,
        });
        const snapshot = operatorSnapshot({
          deviceId,
          health: { status: runtime.status, ok: runtime.ok },
          remoteRouter,
        });
        const devices = snapshot.devices.map((device) => {
          if (device.route === 'local') return { ...device, route_eligibility: 'local' };
          if (device.route !== 'remote') return { ...device, route_eligibility: 'not_routed' };
          let routeEligibility = 'unverified';
          const registry = remoteRouter?.deviceRegistry;
          if (typeof registry?.check === 'function') {
            try {
              routeEligibility = registry.check(device.device_id, {
                adapter: remoteRouter.adapterName || 'commander-http',
              }).eligible
                ? 'eligible'
                : 'ineligible';
            } catch {
              // Missing registry information is not evidence of an eligible host.
            }
          }
          return { ...device, route_eligibility: routeEligibility };
        });
        return jsonRpcResult(
          id,
          jobToolResult({
            schema_version: 1,
            inventory: snapshot.availability.devices,
            devices,
            selection: 'explicit_device_id',
          })
        );
      }
      if (
        ![
          'machine.run',
          'machine.job',
          'machine.lease',
          'machine.workspace',
          'machine.service',
          'machine.task',
          'machine.screenshot',
        ].includes(name)
      ) {
        return jsonRpcError(id, -32601, `Unknown tool: ${name}`);
      }
      let addr;
      try {
        await graphRuntime.assertEffectHandoff({
          operation: name,
          device_id: args.device_id,
          session_id: args.session_id,
          job_id: args.job_id,
          pid: args.pid,
        });
        addr = requireDeviceAddress(args);
      } catch (err) {
        return jsonRpcError(id, -32602, err.message, { code: err.code });
      }
      // Force-closing sockets does not cancel a suspended handler. Stop here
      // before it can admit work into a runtime that is being disposed.
      if (runtimeClosing) {
        return jsonRpcError(id, -32000, 'Gateway is shutting down', { code: 'GATEWAY_CLOSING' });
      }
      if (addr.device_id !== deviceId) {
        if (name === 'machine.screenshot') {
          // ADR-0016: screen.capture is trusted-only, so its hop authenticates the
          // caller before the route lookup. An anonymous caller neither learns which
          // devices exist nor triggers a remote capture. The remote device applies its
          // own screen policy; local screenPolicy never runs on this path.
          if (hopDenied)
            return jsonRpcError(id, -32007, hopDenied.message, { code: hopDenied.code });
        }
        if (!hopRouter?.has?.(addr.device_id)) {
          return jsonRpcError(id, -32001, `unknown device_id: ${addr.device_id}`, {
            code: 'UNKNOWN_DEVICE',
          });
        }
        const sanitizeForwarded = FORWARD_SANITIZERS[name];
        try {
          const forwarded =
            name === 'machine.screenshot'
              ? await hopRouter.forward(addr.device_id, msg, {
                  timeoutMs: SCREENSHOT_REMOTE_FORWARD_TIMEOUT_MS,
                })
              : await hopRouter.forward(addr.device_id, msg);
          // The remote challenge belongs to the gateway hop, not the local caller.
          if (forwarded?.result?.isError === true && forwarded.result._meta?.['mcp/www_authenticate']) {
            return jsonRpcError(id, -32002, 'Remote device unavailable', {
              code: 'REMOTE_DEVICE_UNAVAILABLE',
            });
          }
          return sanitizeForwarded ? sanitizeForwarded(id, forwarded, args) : forwarded;
        } catch (err) {
          if (err instanceof GatewayForwardAuthError) {
            return jsonRpcError(id, -32007, err.message, { code: err.code });
          }
          return jsonRpcError(id, -32002, err instanceof Error ? err.message : String(err), {
            code: err?.code || 'REMOTE_DEVICE_UNAVAILABLE',
          });
        }
      }

      let requestIdentity = null;
      let requestCacheKey = null;
      let requestSemanticFingerprint = null;
      if (name === 'machine.run') {
        try {
          requestIdentity = createRequestIdentity(args);
          requestCacheKey = `${identity.kind === 'oauth' ? `${identity.principal.id}:` : ''}${idempotencyIdentity(requestIdentity)}`;
          requestSemanticFingerprint = requestFingerprint(name, args);
          const cached = idempotencyStore.get(requestCacheKey, requestSemanticFingerprint);
          if (cached) {
            return jsonRpcResult(
              id,
              withRequestMeta(cached.result, requestIdentity, true, cached.persisted_redacted)
            );
          }
        } catch (err) {
          if (err instanceof IdempotencyConflictError || err instanceof RequestIdentityError) {
            return jsonRpcError(id, -32602, err.message, { code: err.code });
          }
          throw err;
        }
      }

      if (name === 'machine.screenshot') {
        if (!screenPolicy) {
          return jsonRpcError(id, -32005, screenshotErrorMessage('SCREEN_CAPTURE_DISABLED'), {
            code: 'SCREEN_CAPTURE_DISABLED',
          });
        }
        if (screenRequireAuth && !authenticatedCaller) {
          return jsonRpcError(id, -32007, screenshotErrorMessage('SCREEN_CAPTURE_AUTH_REQUIRED'), {
            code: 'SCREEN_CAPTURE_AUTH_REQUIRED',
          });
        }
        return serializeCapture(async () => {
          let capturedPath = null;
          try {
            const usage = await measureScreenshots(screenOutputDir);
            requestScreenPolicy.assertScreenCapture(usage);
            const shot = await screenCapture({
              outputDir: screenOutputDir,
              env: screenEnvironment,
              interactive: Boolean(args.interactive),
            });
            capturedPath = shot.path;
            armScreenshotExpiry(shot.path, screenRetentionMs);
            const expiresAt = new Date(Date.now() + screenRetentionMs).toISOString();
            const wantImage = args.include_image !== false;
            let image = null;
            let omitReason;
            if (!wantImage) {
              omitReason = SCREENSHOT_OMIT_REASON.caller_declined;
            } else if (!mcpImageFits(shot.bytes)) {
              omitReason = SCREENSHOT_OMIT_REASON.encoded_size_cap;
            } else {
              const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
              const shotHandle = await fs.open(shot.path, openFlags);
              let bytes;
              try {
                const stat = await shotHandle.stat();
                if (!stat.isFile() || stat.size !== shot.bytes) {
                  throw new ScreenCaptureError(
                    'captured image changed before embedding',
                    'SCREEN_CAPTURE_INTEGRITY_FAILED'
                  );
                }
                bytes = await shotHandle.readFile();
              } finally {
                await shotHandle.close();
              }
              if (sha256hex(bytes) !== shot.sha256) {
                throw new ScreenCaptureError(
                  'captured image hash changed before embedding',
                  'SCREEN_CAPTURE_INTEGRITY_FAILED'
                );
              }
              const data = bytes.toString('base64');
              if (data.length > MAX_MCP_IMAGE_DATA_CHARS) {
                omitReason = SCREENSHOT_OMIT_REASON.encoded_size_cap;
              } else {
                image = { mimeType: shot.mime_type, data };
              }
            }
            const structured = createScreenshotResult({
              device_id: deviceId,
              mime_type: shot.mime_type,
              bytes: shot.bytes,
              sha256: shot.sha256,
              backend: shot.backend,
              captured_at: shot.captured_at,
              expires_at: expiresAt,
              file_ref: { kind: 'local-path', path: shot.path, expires_at: expiresAt },
              blob_ref: {
                kind: 'sha256',
                id: `sha256:${shot.sha256}`,
                sha256: shot.sha256,
                bytes: shot.bytes,
              },
              image_included: Boolean(image),
              ...(omitReason ? { image_omit_reason: omitReason } : {}),
            });
            return jsonRpcResult(id, screenshotToolResult(structured, image));
          } catch (err) {
            if (capturedPath) {
              clearScreenshotExpiry(capturedPath);
              await fs.unlink(capturedPath).catch(() => {});
            }
            if (err instanceof PolicyDeniedError) {
              return jsonRpcError(id, -32003, err.message, { code: 'POLICY_DENIED' });
            }
            if (err instanceof ScreenCaptureError) {
              return jsonRpcError(
                id,
                -32006,
                screenshotErrorMessage(err.code),
                screenshotErrorData(err)
              );
            }
            return jsonRpcError(id, -32006, screenshotErrorMessage('SCREEN_CAPTURE_FAILED'), {
              code: 'SCREEN_CAPTURE_FAILED',
            });
          }
        });
      }

      if (runtimeStartupError) {
        return jsonRpcError(id, -32005, 'local runtime initialization failed', {
          code: 'LOCAL_RUNTIME_UNHEALTHY',
        });
      }

      if (name === 'machine.job') {
        const action = typeof args.action === 'string' ? args.action : 'get';
        if (!['get', 'list', 'input', 'cancel'].includes(action)) {
          return jsonRpcError(id, -32602, `invalid machine.job action: ${action}`);
        }
        if (action !== 'list' && (typeof args.job_id !== 'string' || !args.job_id.trim())) {
          return jsonRpcError(id, -32602, 'job_id is required for get/input/cancel');
        }
        try {
          if (nativeRunClient) {
            if (action === 'list') {
              const runtime = await nativeRunClient.runtime();
              const jobs = (runtime.jobs || [])
                .filter((job) => !args.session_id || job.session_id === args.session_id)
                .map(lifecycleFromNativeRecord);
              return jsonRpcResult(id, jobToolResult({ jobs }));
            }
            if (action === 'input') {
              if (typeof args.input !== 'string')
                return jsonRpcError(id, -32602, 'input is required');
              const snapshot = await nativeRunClient.writeStdin(
                args.job_id,
                args.input.endsWith('\n') ? args.input : `${args.input}\n`
              );
              return jsonRpcResult(id, jobToolResult(lifecycleFromNativeSnapshot(snapshot)));
            }
            if (action === 'cancel') {
              const snapshot = await nativeRunClient.cancel(args.job_id);
              return jsonRpcResult(id, jobToolResult(lifecycleFromNativeSnapshot(snapshot)));
            }
            try {
              const snapshot = await nativeRunClient.snapshot(args.job_id, {
                includeOutput: false,
              });
              return jsonRpcResult(id, jobToolResult(lifecycleFromNativeSnapshot(snapshot)));
            } catch {
              const runtime = await nativeRunClient.runtime();
              const record = (runtime.jobs || []).find((job) => job.job_id === args.job_id);
              if (!record)
                return jsonRpcError(id, -32004, `unknown job_id: ${args.job_id}`, {
                  code: 'UNKNOWN_JOB',
                });
              return jsonRpcResult(id, jobToolResult(lifecycleFromNativeRecord(record)));
            }
          }

          if (action === 'list') {
            const jobs = taskSupervisor
              .listJobs({ device_id: deviceId, session_id: args.session_id })
              .map(lifecycleFromNodeJob);
            return jsonRpcResult(id, jobToolResult({ jobs }));
          }
          const handle = { device_id: deviceId, session_id: args.session_id, job_id: args.job_id };
          const job = taskSupervisor.getJob(handle);
          if (!job)
            return jsonRpcError(id, -32004, `unknown job_id: ${args.job_id}`, {
              code: 'UNKNOWN_JOB',
            });
          if (action === 'input') {
            if (typeof args.input !== 'string')
              return jsonRpcError(id, -32602, 'input is required');
            if (!taskSupervisor.writeStdin(handle, args.input)) {
              return jsonRpcError(id, -32004, `job stdin unavailable: ${args.job_id}`, {
                code: 'JOB_STDIN_UNAVAILABLE',
              });
            }
          } else if (action === 'cancel') {
            taskSupervisor.cancel(handle);
            job.state = 'cancelled';
          }
          return jsonRpcResult(id, jobToolResult(lifecycleFromNodeJob(job)));
        } catch (err) {
          return jsonRpcError(id, -32004, err instanceof Error ? err.message : String(err), {
            code: err?.code || 'JOB_CONTROL_FAILED',
          });
        }
      }

      if (name === 'machine.lease') {
        const action = typeof args.action === 'string' ? args.action : 'get';
        const resourceType = typeof args.resource_type === 'string' ? args.resource_type : '';
        const resourceId = typeof args.resource_id === 'string' ? args.resource_id.trim() : '';
        if (!['get', 'acquire', 'renew', 'release'].includes(action)) {
          return jsonRpcError(id, -32602, `invalid machine.lease action: ${action}`);
        }
        if (!['session', 'job'].includes(resourceType)) {
          return jsonRpcError(id, -32602, 'resource_type must be session or job');
        }
        if (!resourceId) return jsonRpcError(id, -32602, 'resource_id is required');
        const resourceKey = `${resourceType}:${resourceId}`;
        try {
          if (resourceType === 'session') {
            const sessionRecord = taskSupervisor.sessionStore?.get?.({
              device_id: deviceId,
              session_id: resourceId,
            });
            if (!sessionRecord) {
              return jsonRpcError(id, -32004, `unknown session_id: ${resourceId}`, {
                code: 'UNKNOWN_SESSION',
              });
            }
          } else if (nativeRunClient) {
            const runtime = await nativeRunClient.runtime();
            if (!(runtime.jobs || []).some((job) => job.job_id === resourceId)) {
              return jsonRpcError(id, -32004, `unknown job_id: ${resourceId}`, {
                code: 'UNKNOWN_JOB',
              });
            }
          } else if (!taskSupervisor.getJob({ device_id: deviceId, job_id: resourceId })) {
            return jsonRpcError(id, -32004, `unknown job_id: ${resourceId}`, {
              code: 'UNKNOWN_JOB',
            });
          }

          let lease;
          if (action === 'get') {
            lease = leaseRegistry.get(resourceKey);
          } else {
            if (typeof args.owner_id !== 'string' || !args.owner_id.trim()) {
              return jsonRpcError(id, -32602, 'owner_id is required for acquire/renew/release');
            }
            if (
              action !== 'acquire' &&
              (typeof args.lease_id !== 'string' || !args.lease_id.trim())
            ) {
              return jsonRpcError(id, -32602, 'lease_id is required for renew/release');
            }
            const common = { resource_id: resourceKey, owner_id: args.owner_id.trim() };
            if (action === 'acquire') {
              lease = leaseRegistry.acquire({
                ...common,
                ...(args.ttl_ms != null && { ttl_ms: args.ttl_ms }),
              });
            } else if (action === 'renew') {
              lease = leaseRegistry.renew({
                ...common,
                lease_id: args.lease_id,
                ...(args.ttl_ms == null ? {} : { ttl_ms: args.ttl_ms }),
              });
            } else {
              lease = leaseRegistry.release({ ...common, lease_id: args.lease_id });
            }
          }
          return jsonRpcResult(
            id,
            jobToolResult({
              resource_type: resourceType,
              resource_id: resourceId,
              active: Boolean(lease) && action !== 'release',
              lease,
            })
          );
        } catch (err) {
          if (err instanceof LeaseError) {
            return jsonRpcError(id, -32008, err.message, { code: err.code });
          }
          return jsonRpcError(id, -32008, 'lease control failed', { code: 'LEASE_CONTROL_FAILED' });
        }
      }

      if (name === 'machine.workspace') {
        const action = typeof args.action === 'string' ? args.action : 'identify';
        const root = typeof args.root === 'string' ? args.root.trim() : '';
        if (
          ![
            'identify',
            'inspect',
            'claim',
            'renew',
            'assert',
            'release',
            'read',
            'list',
            'search',
            'patch',
            'snapshot',
            'revert',
          ].includes(action)
        ) {
          return jsonRpcError(id, -32602, `invalid machine.workspace action: ${action}`);
        }
        if (!root) return jsonRpcError(id, -32602, 'root is required');
        try {
          requestPolicy.assertFs('read', root);
          if (action === 'identify' || action === 'inspect') {
            return jsonRpcResult(
              id,
              jobToolResult({ workspace: await workspaceGuard.identify(root) })
            );
          }
          if (['read', 'list', 'search', 'patch', 'snapshot', 'revert'].includes(action)) {
            if (!requestWorkspaceTransactions) {
              return jsonRpcError(id, -32008, 'workspace transaction engine is unavailable', {
                code: 'WORKSPACE_MUTATION_UNAVAILABLE',
              });
            }
            if (['patch', 'snapshot', 'revert'].includes(action)) {
              if (typeof args.owner_id !== 'string' || !args.owner_id.trim()) {
                return jsonRpcError(id, -32602, 'owner_id is required for patch/snapshot/revert');
              }
              if (typeof args.lease_id !== 'string' || !args.lease_id.trim()) {
                return jsonRpcError(id, -32602, 'lease_id is required for patch/snapshot/revert');
              }
              if (typeof args.expected_fingerprint !== 'string' || !args.expected_fingerprint) {
                return jsonRpcError(
                  id,
                  -32602,
                  'expected_fingerprint is required for patch/snapshot/revert'
                );
              }
            }
            const txInput = {
              ...args,
              root,
              owner_id: typeof args.owner_id === 'string' ? args.owner_id.trim() : args.owner_id,
            };
            const result =
              action === 'read'
                ? await requestWorkspaceTransactions.read(txInput)
                : action === 'list'
                  ? await requestWorkspaceTransactions.list(txInput)
                  : action === 'search'
                    ? await requestWorkspaceTransactions.search(txInput)
                    : action === 'patch'
                      ? await requestWorkspaceTransactions.patch(txInput)
                      : action === 'snapshot'
                        ? await requestWorkspaceTransactions.snapshot(txInput)
                        : await requestWorkspaceTransactions.revert(txInput);
            return jsonRpcResult(id, jobToolResult(result));
          }
          if (typeof args.owner_id !== 'string' || !args.owner_id.trim()) {
            return jsonRpcError(id, -32602, 'owner_id is required for claim/renew/assert/release');
          }
          let result;
          if (action === 'claim') {
            result = await workspaceGuard.claim({
              root,
              owner_id: args.owner_id.trim(),
              ...(args.ttl_ms == null ? {} : { ttl_ms: args.ttl_ms }),
            });
          } else {
            if (typeof args.lease_id !== 'string' || !args.lease_id.trim()) {
              return jsonRpcError(id, -32602, 'lease_id is required for renew/assert/release');
            }
            if (action === 'renew') {
              result = await workspaceGuard.renew({
                root,
                lease_id: args.lease_id,
                owner_id: args.owner_id.trim(),
                ...(args.ttl_ms == null ? {} : { ttl_ms: args.ttl_ms }),
              });
            } else if (action === 'assert') {
              if (typeof args.expected_fingerprint !== 'string' || !args.expected_fingerprint) {
                return jsonRpcError(id, -32602, 'expected_fingerprint is required for assert');
              }
              result = await workspaceGuard.assertMutation({
                root,
                lease_id: args.lease_id,
                owner_id: args.owner_id.trim(),
                expected_fingerprint: args.expected_fingerprint,
              });
            } else {
              result = await workspaceGuard.release({
                root,
                lease_id: args.lease_id,
                owner_id: args.owner_id.trim(),
              });
            }
          }
          return jsonRpcResult(id, jobToolResult({ ...result, active: action !== 'release' }));
        } catch (err) {
          if (err instanceof PolicyDeniedError) {
            return jsonRpcError(id, -32003, err.message, { code: 'POLICY_DENIED' });
          }
          if (
            err instanceof WorkspaceError ||
            err instanceof LeaseError ||
            err instanceof WorkspaceTransactionError
          ) {
            const data = { code: err.code };
            if (err.details && typeof err.details === 'object') Object.assign(data, err.details);
            return jsonRpcError(id, -32008, err.message, data);
          }
          if (err instanceof FileEngineError) {
            const data = { code: err.code };
            if (typeof err.expected === 'string') data.expected = err.expected;
            if (typeof err.actual === 'string' || err.actual === null) data.actual = err.actual;
            return jsonRpcError(id, -32008, 'workspace transaction rejected', data);
          }
          return jsonRpcError(id, -32008, 'workspace control failed', {
            code: err?.code || 'WORKSPACE_CONTROL_FAILED',
          });
        }
      }

      if (name === 'machine.service') {
        try {
          const result = await serviceController.execute({
            principal: identity.principal,
            action: typeof args.action === 'string' ? args.action : 'status',
            scope: typeof args.scope === 'string' ? args.scope : 'user',
            unit: args.unit,
            apply: args.apply === true,
          });
          return jsonRpcResult(id, jobToolResult(result));
        } catch (err) {
          if (err instanceof PolicyDeniedError) {
            return jsonRpcError(id, -32003, err.message, { code: 'POLICY_DENIED' });
          }
          if (err instanceof ServiceControlError) {
            return jsonRpcError(id, -32009, err.message, {
              code: err.code,
              ...(err.details || {}),
            });
          }
          return jsonRpcError(id, -32009, 'service control failed', {
            code: 'SERVICE_CONTROL_FAILED',
          });
        }
      }

      if (name === 'machine.task') {
        const action = typeof args.action === 'string' ? args.action : 'run';
        if (!['run', 'start', 'status', 'cancel'].includes(action)) {
          return jsonRpcError(id, -32602, `invalid machine.task action: ${action}`);
        }
        let task;
        try {
          if (action === 'status' || action === 'cancel') {
            if (typeof args.task_id !== 'string' || !args.task_id) {
              return jsonRpcError(id, -32602, 'task_id is required for status/cancel');
            }
            task =
              action === 'status'
                ? await taskRunner.status(args.task_id)
                : await taskRunner.cancel(args.task_id);
            if (!task) {
              return jsonRpcError(id, -32004, `unknown task_id: ${args.task_id}`, {
                code: 'UNKNOWN_TASK',
              });
            }
          } else {
            const taskCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd : cwd;
            if (!taskCwd) return jsonRpcError(id, -32602, 'cwd is required');
            try {
              requestPolicy.assertFs('read', taskCwd);
            } catch (err) {
              if (err instanceof PolicyDeniedError) {
                return jsonRpcError(id, -32003, err.message, { code: 'POLICY_DENIED' });
              }
              throw err;
            }
            const input = {
              principal: identity.principal,
              task_id: args.task_id,
              agent_type: args.agent_type,
              prompt: args.prompt,
              cwd: taskCwd,
              timeout_ms: args.timeout_ms,
            };
            task = action === 'start' ? await taskRunner.start(input) : await taskRunner.run(input);
          }
        } catch (err) {
          return jsonRpcError(id, -32602, err instanceof Error ? err.message : String(err));
        }
        return jsonRpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify(task) }],
          structuredContent: task,
          isError: task.status === 'failed',
        });
      }

      const executable =
        typeof args.executable === 'string' && args.executable.trim() ? args.executable : '';
      const command = typeof args.command === 'string' && args.command.trim() ? args.command : '';
      const argv = args.argv == null ? [] : args.argv;
      const explicitMode = args.execution_mode ?? null;
      if (executable && command)
        return jsonRpcError(id, -32602, 'provide executable or command, not both');
      if (!executable && !command)
        return jsonRpcError(
          id,
          -32602,
          'executable is required for v2 exec; legacy command remains compatibility-only'
        );
      if (!Array.isArray(argv) || argv.some((value) => typeof value !== 'string')) {
        return jsonRpcError(id, -32602, 'argv must be an array of strings');
      }
      if (args.stdin != null && typeof args.stdin !== 'string')
        return jsonRpcError(id, -32602, 'stdin must be a string');
      if (
        args.env_overlay != null &&
        (!args.env_overlay ||
          typeof args.env_overlay !== 'object' ||
          Array.isArray(args.env_overlay) ||
          Object.values(args.env_overlay).some((value) => typeof value !== 'string'))
      ) {
        return jsonRpcError(id, -32602, 'env_overlay must be an object of string values');
      }
      if (args.wait != null && args.wait !== 'exit')
        return jsonRpcError(id, -32602, 'v2 typed execution currently requires wait=exit');
      if (explicitMode === 'exec' && !executable)
        return jsonRpcError(id, -32602, 'execution_mode=exec requires executable');
      if (explicitMode === 'shell' && !command)
        return jsonRpcError(id, -32602, 'execution_mode=shell requires command');
      if (executable && explicitMode === 'shell')
        return jsonRpcError(id, -32602, 'execution_mode=shell cannot use executable');
      const executionMode = executable
        ? 'argv'
        : explicitMode === 'shell'
          ? 'raw_shell'
          : 'legacy_shell';
      if (!cwd) return jsonRpcError(id, -32602, 'gateway cwd is required');
      try {
        requestPolicy.assertFs('read', cwd);
        if (executionMode !== 'argv') requestPolicy.assertShell();
        const runSession = taskSupervisor.openSession({
          session_id: addr.session_id,
          cwd,
          owner: 'machine.run',
        });
        const requestedTimeoutMs = Number(args.timeout_ms) > 0 ? Number(args.timeout_ms) : 10_000;
        const executionSpec = {
          session_id: runSession.session_id,
          job_id: addr.job_id,
          ...(executable ? { executable, args: argv } : { command }),
          cwd,
          envOverlay: args.env_overlay || {},
          policy: requestPolicy,
        };
        let envelope;
        if (nativeRunClient) {
          const prepare = executable
            ? taskSupervisor.prepareExec.bind(taskSupervisor)
            : taskSupervisor.prepareRun.bind(taskSupervisor);
          const prepared = prepare(executionSpec);
          if (args.stdin != null) prepared.stdin = args.stdin;
          // The native path bounds the run by a single timeout, so fold the
          // request-scoped policy wall-time budget (fresh lease, not the
          // gateway-lifetime remaining) in here to match the Node supervisor.
          const budgetMs = requestPolicy.remainingWallTimeMs();
          const timeoutMs =
            budgetMs == null ? requestedTimeoutMs : Math.min(requestedTimeoutMs, budgetMs);
          envelope = await runWithCommanderdClient({
            client: nativeRunClient,
            prepared,
            timeoutMs,
            host: deviceId,
            auditStore: taskSupervisor.auditStore,
            principal: requestPolicy.principal.id,
          });
        } else {
          ({ result: envelope } = await taskSupervisor.run({
            ...executionSpec,
            stdin: args.stdin,
            wait: 'exit',
            timeoutMs: requestedTimeoutMs,
          }));
        }
        const toolResult = {
          content: [{ type: 'text', text: JSON.stringify(envelope) }],
          structuredContent: envelope,
          isError: envelope.status !== 'exited' || envelope.exit_code !== 0,
        };
        try {
          idempotencyStore.put(requestCacheKey, requestSemanticFingerprint, toolResult);
        } catch (err) {
          if (err instanceof IdempotencyConflictError) {
            return jsonRpcError(id, -32602, err.message, { code: err.code });
          }
          throw err;
        }
        const response = withRequestMeta(toolResult, requestIdentity, false);
        response._meta.execution_mode = executionMode;
        return jsonRpcResult(id, response);
      } catch (err) {
        if (err instanceof PolicyDeniedError) {
          return jsonRpcError(id, -32003, err.message, { code: 'POLICY_DENIED' });
        }
        if (err instanceof AuditWriteError || err instanceof AuditConfigError) {
          return jsonRpcError(id, -32006, err.message, { code: 'AUDIT_UNAVAILABLE' });
        }
        throw err;
      }
    }
    if (id === undefined) return { notification: true };
    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }

  const observability = createObservability({ env: options.observabilityEnv ?? process.env });

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const headers = {
      ...corsHeaders(origin, req.headers.host, {
        anonymousLoopback: !authConfigured,
        allowedOrigins,
      }),
      'MCP-Protocol-Version': DEFAULT_MCP_PROTOCOL_VERSION,
    };
    const url = new URL(req.url || '/', `http://${urlAuthorityHost(host)}`);

    if (
      url.pathname === '/mcp' &&
      !mcpBrowserOriginAllowed(req.headers.origin, req.headers.host, {
        anonymousLoopback: !authConfigured,
        allowedOrigins,
      })
    ) {
      res.writeHead(403, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: 'forbidden MCP origin or host' }));
      return;
    }

    if (url.pathname === '/healthz' && req.method === 'GET') {
      let runtime;
      try {
        runtime = runtimeHealthSnapshot({
          deviceId,
          persistDir: options.persistDir || null,
          nativeCommanderdPath,
          startupError: runtimeStartupError,
          nativeProbe: nativeCommanderdProbe,
        });
      } catch {
        runtime = {
          ok: false,
          status: 'unhealthy',
          execution_mode: 'compatibility',
          degraded_reasons: ['runtime_health_probe_failed'],
        };
      }
      res.writeHead(runtime.ok ? 200 : 503, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          ok: runtime.ok,
          status: runtime.status,
          service: 'chefgroep-commander-gateway',
          device_id: deviceId,
          protocol_version: DEFAULT_MCP_PROTOCOL_VERSION,
          remote_routes: remoteRouter?.size || 0,
          auth_required: authConfigured,
          release: releaseIdentity,
          runtime,
        })
      );
      return;
    }

    if (url.pathname === '/graph' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(graphRuntime.describe()));
      return;
    }
    if (url.pathname === '/graph') {
      res.writeHead(405, {
        'Content-Type': 'application/json',
        Allow: 'GET',
      });
      res.end(JSON.stringify({ error: 'method not allowed' }));
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const metadataPaths =
      oauth?.metadataPaths ??
      (authorizationServer
        ? ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']
        : []);
    if (req.method === 'GET' && metadataPaths.includes(url.pathname)) {
      const document = oauth
        ? oauth.metadata
        : (() => {
            const resource = protectedResourceUrl(req);
            if (!resource) return null;
            return {
              resource,
              authorization_servers: [authorizationServer],
              scopes_supported: [...OAUTH_SCOPES],
              bearer_methods_supported: ['header'],
            };
          })();
      if (!document) {
        res.writeHead(400, {
          ...headers,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: 'invalid host' }));
        return;
      }
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(document));
      return;
    }

    if (operatorWeb) {
      const handled = await operatorWeb.handle(req, res, url, {
        host,
        readBody,
        snapshot: () => {
          const runtime = runtimeHealthSnapshot({
            deviceId,
            persistDir: options.persistDir || null,
            nativeCommanderdPath,
            startupError: runtimeStartupError,
            nativeProbe: nativeCommanderdProbe,
          });
          return operatorSnapshot({
            deviceId,
            health: {
              ok: runtime.ok,
              status: runtime.status,
              service: 'chefgroep-commander-gateway',
              auth_required: authConfigured,
              runtime,
            },
            mcpSessions,
            remoteRouter,
            taskSupervisor,
          });
        },
      });
      if (handled) return;
    }

    if (url.pathname !== '/mcp') {
      res.writeHead(404, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }

    function authFailure(error) {
      let challenge = 'Bearer';
      if (error.status !== 503) {
        if (oauth) challenge = oauth.challenge(error.code, error.scope);
        else if (authorizationServer) {
          const resource = protectedResourceUrl(req);
          const metadataUrl = resource
            ? `${new URL(resource).origin}/.well-known/oauth-protected-resource/mcp`
            : null;
          challenge = bearerChallenge({ metadataUrl, code: error.code, scope: error.scope });
        }
      }
      res.writeHead(error.status, {
        ...headers,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(error.status !== 503 ? { 'WWW-Authenticate': challenge } : {}),
      });
      res.end(JSON.stringify({ error: error.message }));
    }

    let identity = anonymousIdentity;
    try {
      const bindHost = req.socket?.localAddress || host;
      if (bearerToken && bearerAuthorized(req.headers.authorization, bearerToken))
        identity = staticIdentity;
      else if (
        anonymousMcpAllowed(bindHost, req.socket?.remoteAddress, {
          bearerConfigured: Boolean(bearerToken),
          remoteBound,
          oauthConfigured: Boolean(oauth),
        })
      )
        identity = anonymousIdentity;
      else if (oauth) identity = await oauth.authenticate(req.headers.authorization);
      else throw new GatewayAuthenticationError('unauthorized');
      if (identity.kind === 'oauth' && !identity.scopes.includes('commander:read')) {
        const error = new GatewayAuthenticationError(
          'insufficient scope',
          403,
          'insufficient_scope'
        );
        error.scope = 'commander:read';
        throw error;
      }
    } catch (error) {
      authFailure(
        error instanceof GatewayAuthenticationError
          ? error
          : new GatewayAuthenticationError('authentication service unavailable', 503)
      );
      return;
    }

    const requestedSession = req.headers['mcp-session-id'];
    function resolveOwnedSession() {
      const sessionId = requestedSession ? String(requestedSession) : null;
      const nowMs = sessionNow();
      const session = mcpSessions.get(sessionId);
      if (session && nowMs - (session.lastSeen ?? session.created ?? 0) >= mcpSessionTtlMs) {
        evictSession(sessionId);
      }
      const active = mcpSessions.get(sessionId);
      if (!active) {
        res.writeHead(sessionId ? 404 : 400, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ error: sessionId ? 'unknown session' : 'missing Mcp-Session-Id' })
        );
        return null;
      }
      if (!sameGatewayIdentity(active.identity, identity)) {
        authFailure(
          new GatewayAuthenticationError('session identity mismatch', 403, 'invalid_token')
        );
        return null;
      }
      // The negotiated version belongs to the authenticated MCP session, not
      // to a server-wide default or to an independently negotiated remote hop.
      const requestVersion = req.headers['mcp-protocol-version'];
      if (requestVersion !== undefined && requestVersion !== active.protocolVersion) {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ error: 'MCP-Protocol-Version does not match the initialized session' })
        );
        return null;
      }
      active.lastSeen = nowMs;
      mcpSessions.delete(sessionId);
      mcpSessions.set(sessionId, active);
      headers['MCP-Protocol-Version'] = active.protocolVersion;
      return sessionId;
    }

    // Unauthenticated loopback clients retain their sessionless GET transport probe,
    // but any provided Mcp-Session-Id is validated before registering a stream.
    // DELETE /mcp always requires a valid Mcp-Session-Id.
    let validatedSessionId = null;
    if (
      req.method === 'DELETE' ||
      (req.method === 'GET' && (oauth || bearerToken || requestedSession !== undefined))
    ) {
      validatedSessionId = resolveOwnedSession();
      if (!validatedSessionId) return;
    }

    if (req.method === 'GET') {
      if (runtimeClosing) {
        res.writeHead(503, {
          ...headers,
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: 'Gateway is shutting down', code: 'GATEWAY_CLOSING' }));
        return;
      }
      const streamSessionId = validatedSessionId;
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      trackSseStream(res, streamSessionId);
      const cleanupStream = () => {
        untrackSseStream(res);
        if (!res.writableEnded) {
          try {
            res.end();
          } catch {
            /* ignore */
          }
        }
      };
      res.on('close', cleanupStream);
      res.on('error', cleanupStream);
      return;
    }

    if (req.method === 'DELETE') {
      evictSession(validatedSessionId);
      res.writeHead(204, headers);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, headers);
      res.end();
      return;
    }

    let raw;
    try {
      raw = await readBody(req);
    } catch (err) {
      res.writeHead(err.statusCode || 400, headers);
      res.end();
      return;
    }

    if (runtimeClosing) {
      res.writeHead(503, { ...headers, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'Gateway is shutting down', code: 'GATEWAY_CLOSING' }));
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(jsonRpcError(null, -32700, 'Parse error')));
      return;
    }

    const isBatch = Array.isArray(msg);
    const batch = isBatch ? msg : [msg];
    const rpcObject = (item) => item && !Array.isArray(item) && typeof item === 'object';
    const hasId = (item) => Object.prototype.hasOwnProperty.call(item, 'id');
    const validRequestId = (id) =>
      typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
    const rpcKind = (item) => {
      if (!rpcObject(item) || item.jsonrpc !== '2.0') return 'invalid';
      if (typeof item.method === 'string') {
        if (!hasId(item)) return 'notification';
        return validRequestId(item.id) ? 'request' : 'invalid';
      }
      if ('result' in item || 'error' in item) return 'response';
      return 'invalid';
    };
    const requests = batch.filter((item) => rpcKind(item) === 'request');
    const initializeRequests = requests.filter((item) => item.method === 'initialize');
    const initializeMessage = initializeRequests[0] || null;

    if (isBatch && batch.length === 0) {
      res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(jsonRpcError(null, -32600, 'Invalid Request')));
      return;
    }

    let oauthToolChallenges = null;
    if (identity.kind === 'oauth') {
      const catalog = toolsList({ targetFabric, targetExecutionEnabled }).tools;
      if (appSurface) catalog.push(appSurface.tool);
      for (const item of batch) {
        if (!['request', 'notification'].includes(rpcKind(item))) continue;
        const scopes = requiredOAuthScopes(item, catalog);
        if (!scopes || scopes.some((scope) => !identity.scopes.includes(scope))) {
          const scopeString = (scopes || ['commander:read', 'commander:execute']).join(' ');
          if (scopes && item.method === 'tools/call' && rpcKind(item) === 'request') {
            if (!oauthToolChallenges) oauthToolChallenges = new Map();
            oauthToolChallenges.set(item, scopeString);
            continue;
          }
          const error = new GatewayAuthenticationError(
            scopes ? 'insufficient scope' : 'unsupported OAuth operation',
            403,
            'insufficient_scope'
          );
          error.scope = scopeString;
          authFailure(error);
          return;
        }
      }
    }

    let sessionId;
    if (initializeMessage) {
      if (requestedSession !== undefined) {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'initialize must not include Mcp-Session-Id' }));
        return;
      }
      const protocolVersion = negotiateMcpProtocolVersion(
        initializeMessage.params?.protocolVersion
      );
      if (isBatch && protocolVersion !== '2025-03-26') {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(jsonRpcError(null, -32600, 'JSON-RPC batching requires MCP 2025-03-26'))
        );
        return;
      }
      sessionId = crypto.randomUUID();
      const nowMs = sessionNow();
      pruneMcpSessions(nowMs);
      mcpSessions.set(sessionId, {
        created: nowMs,
        lastSeen: nowMs,
        identity,
        protocolVersion,
      });
      headers['MCP-Protocol-Version'] = protocolVersion;
    } else {
      sessionId = resolveOwnedSession();
      if (!sessionId) return;
      if (isBatch && mcpSessions.get(sessionId)?.protocolVersion !== '2025-03-26') {
        res.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(jsonRpcError(null, -32600, 'JSON-RPC batching requires MCP 2025-03-26'))
        );
        return;
      }
    }

    async function processRpc(item) {
      const kind = rpcKind(item);
      if (kind === 'invalid') {
        return jsonRpcError(validRequestId(item?.id) ? item.id : null, -32600, 'Invalid Request');
      }
      if (kind !== 'request') return null;
      if (item.method === 'initialize' && item !== initializeMessage) {
        return jsonRpcError(
          item.id ?? null,
          -32600,
          'Only one initialize request is accepted per batch'
        );
      }
      const missingToolScope = oauthToolChallenges?.get(item);
      if (missingToolScope) {
        const toolName = typeof item.params?.name === 'string' ? item.params.name : 'tool';
        return jsonRpcResult(item.id, {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Insufficient scope for ${toolName}: requires ${missingToolScope}`,
            },
          ],
          _meta: {
            'mcp/www_authenticate': [oauth.challenge('insufficient_scope', missingToolScope)],
          },
        });
      }
      try {
        if (
          item.method === 'tools/call' &&
          (identity.kind === 'oauth' ||
            item.params?.name === 'target.prepare' ||
            item.params?.name === 'target.execute')
        ) {
          taskSupervisor.auditStore?.append({
            type: 'gateway.request',
            action: item.params.name,
            // The tool handler has not yet authorized this specific action.
            // Record receipt only: SPACE can fail OAuth or ownership admission.
            status: 'requested',
            principal: identity.principal?.id ?? 'anonymous',
            device_id: deviceId,
            session_id: `mcp_${sessionId}`,
            job_id: `request_${crypto.randomUUID()}`,
            redacted_summary:
              identity.kind === 'oauth'
                ? 'OAuth tool request received; tool-level admission pending'
                : 'Gateway tool request received; tool-level admission pending',
          });
        }
        return await handleRpc(item, sessionId, identity);
      } catch (err) {
        observability.captureError('gateway_rpc');
        // CWE-209: unexpected handler exceptions must not echo err.message
        // (paths, driver errors) across the MCP boundary. Intentional,
        // policy-driven errors are returned as JSON-RPC replies inside
        // handleRpc and never reach this catch.
        return jsonRpcError(item.id ?? null, -32603, 'Internal error');
      }
    }

    // JSON-RPC batches are unordered. Process initialize first when present so
    // the rest of the batch can use the freshly allocated MCP session.
    const ordered = initializeMessage
      ? [initializeMessage, ...batch.filter((item) => item !== initializeMessage)]
      : batch;
    const replies = [];
    for (const item of ordered) {
      const reply = await processRpc(item);
      if (reply && !reply.notification) replies.push(reply);
    }

    if (replies.length === 0) {
      res.writeHead(202, { ...headers, 'Mcp-Session-Id': sessionId });
      res.end();
      return;
    }

    const body = isBatch ? replies : replies[0];
    res.writeHead(200, {
      ...headers,
      'Content-Type': 'application/json',
      'Mcp-Session-Id': sessionId,
    });
    res.end(JSON.stringify(body));
  });

  const extraServers = [];
  function closeRuntime() {
    if (runtimeClosing) return runtimeClosing;
    runtimeClosing = (async () => {
      for (const timer of screenshotExpiryTimers.values()) clearTimeout(timer);
      screenshotExpiryTimers.clear();
      for (const stream of sseStreams.keys()) {
        try {
          stream.end();
          stream.destroy?.();
        } catch {
          /* ignore */
        }
      }
      sseStreams.clear();
      sseStreamsBySession.clear();
      const serverResults = await Promise.allSettled(
        [server, ...extraServers].map(
          (item) =>
            new Promise((resolve, reject) => {
              item.closeIdleConnections?.();
              item.close((err) =>
                err && err.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(err) : resolve()
              );
              item.closeAllConnections?.();
            })
        )
      );
      const disposerResults = await Promise.allSettled([
        Promise.resolve().then(() => taskRunner.dispose?.()),
        Promise.resolve().then(() => nativeRunClient?.close?.()),
        Promise.resolve().then(() => taskSupervisor.dispose?.()),
        Promise.resolve().then(() => idempotencyStore.compact?.()),
      ]);
      mcpSessions.clear();
      const failures = [...serverResults, ...disposerResults]
        .filter((r) => r.status === 'rejected')
        .map((r) => r.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'gateway runtime close failed');
    })();
    return runtimeClosing;
  }
  return {
    server,
    deviceId,
    host,
    sessionCount() {
      return mcpSessions.size;
    },
    async listen() {
      assertRemoteBindAuthenticated(
        { host, fleetHost },
        {
          bearerToken,
          authorizationServer,
          oauth,
          treatBindAsRemote,
        }
      );
      observability.start({ startupFailed: runtimeStartupError });
      const listening = await new Promise((resolve, reject) => {
        const onError = async (err) => {
          observability.captureError('gateway_listen');
          try {
            await closeRuntime();
          } catch {
            // Preserve the original bind failure.
          }
          await observability.close();
          reject(err);
        };
        server.once('error', onError);
        server.listen(port, host, () => {
          server.removeListener('error', onError);
          const addr = server.address();
          const openFleet =
            fleetHost && fleetHost !== host
              ? new Promise((resolveFleet, rejectFleet) => {
                  const fleetServer = http.createServer();
                  extraServers.push(fleetServer);
                  fleetServer.on('request', (req, res) => server.emit('request', req, res));
                  fleetServer.once('error', rejectFleet);
                  fleetServer.listen(addr.port, fleetHost, resolveFleet);
                })
              : Promise.resolve();
          openFleet.then(
            () =>
              resolve({
                host: addr.address,
                port: addr.port,
                url: `http://${urlAuthorityHost(addr.address)}:${addr.port}/mcp`,
                healthUrl: `http://${urlAuthorityHost(addr.address)}:${addr.port}/healthz`,
              }),
            (err) => void onError(err)
          );
        });
      });
      try {
        await reconcileScreenshotExpiry();
      } catch {
        // Retention re-arm is best-effort. Capture still fail-closes on an
        // insecure dir; run/task/healthz must stay up.
      }
      return listening;
    },
    async close() {
      try {
        await closeRuntime();
      } catch (err) {
        observability.captureError('gateway_close');
        throw err;
      } finally {
        await observability.close();
      }
    },
  };
}
