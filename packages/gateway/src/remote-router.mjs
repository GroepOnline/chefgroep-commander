import {
  DEFAULT_MCP_PROTOCOL_VERSION,
  isSupportedMcpProtocolVersion,
} from './mcp-version.mjs';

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
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(url.hostname);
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
    this.bearerToken = bearerToken || null;
    this.deviceRegistry = deviceRegistry || null;
    this.adapterName = String(adapterName || 'commander-http');
    this.routes = new Map();
    this.sessions = new Map();
    this.sessionVersions = new Map();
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

    const callTimeoutMs = options.timeoutMs ?? this.timeoutMs;

    let sessionId = this.sessions.get(deviceId) || null;
    if (!sessionId) sessionId = await this.#initialize(deviceId, baseUrl);

    let response = await this.#post(baseUrl, request, sessionId, callTimeoutMs, this.sessionVersions.get(deviceId));
    if (response.status === 404) {
      this.sessions.delete(deviceId);
      this.sessionVersions.delete(deviceId);
      sessionId = await this.#initialize(deviceId, baseUrl);
      response = await this.#post(baseUrl, request, sessionId, callTimeoutMs, this.sessionVersions.get(deviceId));
    }
    if (!response.ok) {
      throw new RemoteRouteError(
        `remote device ${deviceId} returned HTTP ${response.status}`,
        'REMOTE_DEVICE_UNAVAILABLE'
      );
    }
    return response.json();
  }

  async #initialize(deviceId, baseUrl) {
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
    const response = await this.#post(baseUrl, init, null);
    if (!response.ok) {
      throw new RemoteRouteError(
        `cannot initialize remote device ${deviceId}: HTTP ${response.status}`,
        'REMOTE_DEVICE_UNAVAILABLE'
      );
    }
    const sessionId = response.headers.get('mcp-session-id');
    if (!sessionId) {
      throw new RemoteRouteError(
        `remote device ${deviceId} did not return Mcp-Session-Id`,
        'REMOTE_PROTOCOL_ERROR'
      );
    }
    const initialized = await response.json();
    if (initialized.error) {
      throw new RemoteRouteError('remote device rejected MCP initialize', 'REMOTE_PROTOCOL_ERROR');
    }
    const negotiatedVersion = initialized.result?.protocolVersion || this.protocolVersion;
    if (!isSupportedMcpProtocolVersion(negotiatedVersion)) {
      throw new RemoteRouteError(
        'remote device returned unsupported MCP protocol version',
        'REMOTE_PROTOCOL_ERROR'
      );
    }
    // Each downstream MCP session negotiates independently from ChatGPT.
    this.sessionVersions.set(deviceId, negotiatedVersion);
    this.sessions.set(deviceId, sessionId);
    return sessionId;
  }

  #post(baseUrl, body, sessionId, timeoutMs = this.timeoutMs, protocolVersion = this.protocolVersion) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': protocolVersion,
    };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    if (this.bearerToken) headers.authorization = `Bearer ${this.bearerToken}`;
    return this.fetchImpl(`${baseUrl}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
  }
}
