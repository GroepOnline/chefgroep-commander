import { DEFAULT_MCP_PROTOCOL_VERSION, isSupportedMcpProtocolVersion } from './mcp-version.mjs';

export class RemoteRouteError extends Error {
  constructor(message, code = 'REMOTE_ROUTE_ERROR', { eligibilityReason = null } = {}) {
    super(message);
    this.name = 'RemoteRouteError';
    this.code = code;
    this.eligibilityReason = eligibilityReason;
  }
}

function publicEligibilityReason(reason) {
  if (typeof reason !== 'string') return 'ineligible';
  if (reason.startsWith('missing_capability:')) return 'missing_capability';
  if (
    /^(unknown_device|lifecycle_[a-z-]+|host_[a-z-]+|adapter_(?:missing|[a-z-]+)|credential_[a-z-]+)$/.test(
      reason
    )
  ) {
    return reason;
  }
  return 'ineligible';
}

function normalizeBaseUrl(raw) {
  const url = new URL(String(raw));
  if (url.username || url.password) {
    throw new RemoteRouteError('device route URL must not contain credentials', 'INVALID_ROUTE');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new RemoteRouteError(
      'device route must use HTTPS (HTTP only allowed on loopback)',
      'INVALID_ROUTE'
    );
  }
  if (url.search || url.hash) {
    throw new RemoteRouteError(
      'device route URL must not contain query or fragment',
      'INVALID_ROUTE'
    );
  }
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.toString().replace(/\/$/, '');
}

export function parseDeviceRoutes(raw) {
  if (!raw || !String(raw).trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch (err) {
    throw new RemoteRouteError(
      `COMMANDER_DEVICE_ROUTES must be JSON: ${err.message}`,
      'INVALID_ROUTE_CONFIG'
    );
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new RemoteRouteError('COMMANDER_DEVICE_ROUTES must be an object', 'INVALID_ROUTE_CONFIG');
  }
  const out = {};
  for (const [deviceId, route] of Object.entries(parsed)) {
    if (!/^dev_[A-Za-z0-9_-]+$/.test(deviceId)) {
      throw new RemoteRouteError(`invalid device route key: ${deviceId}`, 'INVALID_ROUTE_CONFIG');
    }
    out[deviceId] = normalizeBaseUrl(route);
  }
  return out;
}

function parseSseJsonRpc(raw, deviceId, expectedId = undefined) {
  const messages = [];
  let dataLines = [];
  const flush = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload) return;
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) {
        for (const message of parsed) messages.push(message);
      } else {
        messages.push(parsed);
      }
    } catch {
      throw new RemoteRouteError(
        `remote device ${deviceId} returned invalid JSON`,
        'REMOTE_PROTOCOL_ERROR'
      );
    }
  };
  for (const line of raw.split(/\r\n|\n|\r/)) {
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }
  flush();
  if (messages.length === 0) {
    throw new RemoteRouteError(
      `remote device ${deviceId} returned empty SSE stream`,
      'REMOTE_PROTOCOL_ERROR'
    );
  }
  if (expectedId !== undefined) {
    const matched = messages.find(
      (msg) => msg && typeof msg === 'object' && Object.hasOwn(msg, 'id') && msg.id === expectedId
    );
    if (matched) return matched;
    throw new RemoteRouteError(
      `remote device ${deviceId} returned SSE response with unexpected id`,
      'REMOTE_PROTOCOL_ERROR'
    );
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const msg = messages[index];
    if (msg && typeof msg === 'object' && ('result' in msg || 'error' in msg)) {
      return msg;
    }
  }
  return messages[messages.length - 1];
}

function parseRemoteResponseBody(raw, contentType, deviceId, expectedId = undefined) {
  const mediaType = (contentType || '').split(';', 1)[0].trim().toLowerCase();
  if (mediaType === 'text/event-stream') {
    return parseSseJsonRpc(raw, deviceId, expectedId);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new RemoteRouteError(
      `remote device ${deviceId} returned invalid JSON`,
      'REMOTE_PROTOCOL_ERROR'
    );
  }
}

function requiredCapabilitiesForRequest(request) {
  if (request?.method !== 'tools/call') return [];
  const tool = request?.params?.name;
  const args = request?.params?.arguments || {};
  if (tool === 'machine.run') {
    return args.execution_mode === 'shell' ? ['process.exec', 'process.shell'] : ['process.exec'];
  }
  if (tool === 'machine.task' || tool === 'machine.job' || tool === 'machine.lease') {
    return ['process.exec'];
  }
  if (tool === 'machine.workspace') {
    const action = typeof args.action === 'string' ? args.action : 'identify';
    return ['patch', 'snapshot', 'revert'].includes(action) ? ['fs.read', 'fs.write'] : ['fs.read'];
  }
  if (tool === 'machine.service') {
    const action = typeof args.action === 'string' ? args.action : 'status';
    const scope = typeof args.scope === 'string' ? args.scope : 'user';
    const unit = typeof args.unit === 'string' ? args.unit : '';
    return unit ? [`system.service:${action}:${scope}:${unit}`] : ['system.service'];
  }
  if (tool === 'machine.screenshot') return ['screen.capture'];
  return [];
}

export class RemoteDeviceRouter {
  constructor({
    routes = {},
    fetchImpl = globalThis.fetch,
    protocolVersion = DEFAULT_MCP_PROTOCOL_VERSION,
    timeoutMs = 15_000,
    maxResponseBytes = 12 * 1024 * 1024,
    bearerToken = null,
    deviceRegistry = null,
    adapterName = 'commander-http',
  } = {}) {
    if (typeof fetchImpl !== 'function') throw new TypeError('RemoteDeviceRouter requires fetch');
    if (!isSupportedMcpProtocolVersion(protocolVersion)) {
      throw new TypeError('RemoteDeviceRouter requires a supported MCP protocol version');
    }
    this.fetchImpl = fetchImpl;
    this.protocolVersion = protocolVersion;
    this.timeoutMs = timeoutMs;
    this.maxResponseBytes =
      Number.isInteger(maxResponseBytes) && maxResponseBytes > 0
        ? maxResponseBytes
        : 12 * 1024 * 1024;
    this.bearerToken = bearerToken || null;
    this.deviceRegistry = deviceRegistry || null;
    this.adapterName = String(adapterName || 'commander-http');
    this.routes = new Map();
    this.sessions = new Map();
    this.sessionVersions = new Map();
    this.initializing = new Map();
    for (const [deviceId, route] of Object.entries(routes)) {
      this.routes.set(deviceId, normalizeBaseUrl(route));
    }
  }

  get size() {
    return this.routes.size;
  }

  has(deviceId) {
    return this.routes.has(deviceId);
  }

  routeFor(deviceId) {
    return this.routes.get(deviceId) || null;
  }

  async forward(deviceId, request, options = {}) {
    const baseUrl = this.routeFor(deviceId);
    if (!baseUrl)
      throw new RemoteRouteError(`unknown remote device: ${deviceId}`, 'UNKNOWN_DEVICE');
    if (this.deviceRegistry) {
      const eligibility = this.deviceRegistry.check(deviceId, {
        adapter: this.adapterName,
        requiredCapabilities: requiredCapabilitiesForRequest(request),
      });
      if (!eligibility.eligible) {
        const eligibilityReason = publicEligibilityReason(eligibility.reason);
        throw new RemoteRouteError(
          `remote device ${deviceId} is not eligible for adapter ${this.adapterName}: ${eligibilityReason}`,
          'DEVICE_ROUTE_INELIGIBLE',
          { eligibilityReason }
        );
      }
    }

    if (
      options.timeoutMs !== undefined &&
      (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
    ) {
      throw new RemoteRouteError('invalid remote timeout', 'INVALID_TIMEOUT');
    }
    const callTimeoutMs = options.timeoutMs ?? this.timeoutMs;

    let sessionId = this.sessions.get(deviceId) || null;
    if (!sessionId) sessionId = await this.#ensureSession(deviceId, baseUrl);

    let post = await this.#post(baseUrl, request, deviceId, {
      sessionId,
      timeoutMs: callTimeoutMs,
      protocolVersion: this.sessionVersions.get(deviceId),
    });
    try {
      if (post.response.status === 404) {
        await post.response.body?.cancel?.().catch(() => {});
        post.cleanup();
        this.#invalidateSession(deviceId, sessionId);
        sessionId = await this.#ensureSession(deviceId, baseUrl);
        post = await this.#post(baseUrl, request, deviceId, {
          sessionId,
          timeoutMs: callTimeoutMs,
          protocolVersion: this.sessionVersions.get(deviceId),
        });
      }
      if (!post.response.ok) {
        await post.response.body?.cancel?.().catch(() => {});
        throw new RemoteRouteError(
          `remote device ${deviceId} returned HTTP ${post.response.status}`,
          'REMOTE_DEVICE_UNAVAILABLE'
        );
      }
      return await this.#readJson(post.response, deviceId, request?.id);
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new RemoteRouteError(`remote device ${deviceId} timed out`, 'REMOTE_TIMEOUT');
      }
      throw error;
    } finally {
      post.cleanup();
    }
  }

  async #readJson(response, deviceId, expectedId = undefined) {
    const contentType = response.headers?.get?.('content-type') || '';
    const contentLength = response.headers?.get?.('content-length');
    if (contentLength !== null && contentLength !== undefined) {
      const declared = Number(contentLength);
      if (Number.isFinite(declared) && declared > this.maxResponseBytes) {
        throw new RemoteRouteError(
          `remote device ${deviceId} response exceeded maximum size`,
          'REMOTE_PROTOCOL_ERROR'
        );
      }
    }
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > this.maxResponseBytes) {
            await reader.cancel().catch(() => {});
            throw new RemoteRouteError(
              `remote device ${deviceId} response exceeded maximum size`,
              'REMOTE_PROTOCOL_ERROR'
            );
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock?.();
      }
      const raw = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
      return parseRemoteResponseBody(raw, contentType, deviceId, expectedId);
    }
    if (typeof response.text === 'function') {
      const raw = await response.text();
      if (Buffer.byteLength(raw, 'utf8') > this.maxResponseBytes) {
        throw new RemoteRouteError(
          `remote device ${deviceId} response exceeded maximum size`,
          'REMOTE_PROTOCOL_ERROR'
        );
      }
      return parseRemoteResponseBody(raw, contentType, deviceId, expectedId);
    }
    return response.json();
  }

  #invalidateSession(deviceId, expectedSessionId) {
    if (this.sessions.get(deviceId) === expectedSessionId) {
      this.sessions.delete(deviceId);
      this.sessionVersions.delete(deviceId);
    }
  }

  async #ensureSession(deviceId, baseUrl) {
    // A late 404 can arrive after another caller has installed a fresh session.
    const cached = this.sessions.get(deviceId);
    if (cached) return cached;
    const existing = this.initializing.get(deviceId);
    if (existing) return existing;
    const flight = this.#initialize(deviceId, baseUrl);
    this.initializing.set(deviceId, flight);
    try {
      return await flight;
    } finally {
      if (this.initializing.get(deviceId) === flight) {
        this.initializing.delete(deviceId);
      }
    }
  }

  async #initialize(deviceId, baseUrl, timeoutMs = this.timeoutMs) {
    const init = {
      jsonrpc: '2.0',
      id: `route-init-${deviceId}`,
      method: 'initialize',
      params: {
        protocolVersion: this.protocolVersion,
        capabilities: {},
        clientInfo: { name: 'chefgroep-commander-router', version: '0.0.0' },
      },
    };
    const post = await this.#post(baseUrl, init, deviceId, { timeoutMs });
    try {
      if (!post.response.ok) {
        await post.response.body?.cancel?.().catch(() => {});
        throw new RemoteRouteError(
          `cannot initialize remote device ${deviceId}: HTTP ${post.response.status}`,
          'REMOTE_DEVICE_UNAVAILABLE'
        );
      }
      const sessionId = post.response.headers.get('mcp-session-id');
      if (!sessionId) {
        await post.response.body?.cancel?.().catch(() => {});
        throw new RemoteRouteError(
          `remote device ${deviceId} did not return Mcp-Session-Id`,
          'REMOTE_PROTOCOL_ERROR'
        );
      }
      const initialized = await this.#readJson(post.response, deviceId, init.id);
      if (initialized.error) {
        throw new RemoteRouteError(
          'remote device rejected MCP initialize',
          'REMOTE_PROTOCOL_ERROR'
        );
      }
      const negotiatedVersion = initialized.result?.protocolVersion || this.protocolVersion;
      if (!isSupportedMcpProtocolVersion(negotiatedVersion)) {
        throw new RemoteRouteError(
          'remote device returned unsupported MCP protocol version',
          'REMOTE_PROTOCOL_ERROR'
        );
      }
      const notifyPost = await this.#post(
        baseUrl,
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        deviceId,
        { sessionId, timeoutMs, protocolVersion: negotiatedVersion }
      );
      try {
        await notifyPost.response.body?.cancel?.().catch(() => {});
        if (!notifyPost.response.ok) {
          throw new RemoteRouteError(
            `cannot complete initialize handshake for remote device ${deviceId}: HTTP ${notifyPost.response.status}`,
            'REMOTE_DEVICE_UNAVAILABLE'
          );
        }
      } finally {
        notifyPost.cleanup();
      }
      // Each downstream MCP session negotiates independently from ChatGPT.
      this.sessionVersions.set(deviceId, negotiatedVersion);
      this.sessions.set(deviceId, sessionId);
      return sessionId;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new RemoteRouteError(`remote device ${deviceId} timed out`, 'REMOTE_TIMEOUT');
      }
      throw error;
    } finally {
      post.cleanup();
    }
  }

  async #post(
    baseUrl,
    body,
    deviceId,
    { sessionId = null, timeoutMs = this.timeoutMs, protocolVersion = this.protocolVersion } = {}
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    const cleanup = () => clearTimeout(timer);
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': protocolVersion,
    };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    if (this.bearerToken) headers.authorization = `Bearer ${this.bearerToken}`;
    try {
      const response = await this.fetchImpl(`${baseUrl}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: controller.signal,
      });
      return { response, cleanup };
    } catch (error) {
      cleanup();
      if (error instanceof RemoteRouteError) throw error;
      if (error?.name === 'AbortError') {
        throw new RemoteRouteError(`remote device ${deviceId} timed out`, 'REMOTE_TIMEOUT');
      }
      throw new RemoteRouteError(
        `remote device ${deviceId} unreachable`,
        'REMOTE_DEVICE_UNAVAILABLE'
      );
    }
  }
}
