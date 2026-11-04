import fs from 'node:fs';
import path from 'node:path';

const CLIENT_VERSION = JSON.parse(
  fs.readFileSync(new URL('../../../package.json', import.meta.url))).version;
const TOOLS = Object.freeze([
  'get_window_state', 'get_desktop_state', 'click', 'type_text', 'verify_state',
]);
const TOOL_SET = new Set(TOOLS);
const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
// MCP protocol versions are date strings ('2025-06-18') or 'draft'; keep the
// accepted shape bounded so a hostile initialize result cannot inject header bytes.
const PROTOCOL_VERSION = /^[A-Za-z0-9._:-]{1,64}$/;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_INPUT_BYTES = 64 * 1024;

export class CuaSpacesMcpError extends Error {
  constructor(message, { code = 'CUA_SPACES_MCP_ERROR', ambiguous = false } = {}) {
    super(message);
    this.name = 'CuaSpacesMcpError';
    this.code = code;
    this.ambiguous = ambiguous;
    this.recoveryRequired = ambiguous;
    this.verified = false;
  }
}

// Hostname, optional :port, or bracketed IPv6 with optional :port.
const APPROVED_HOST = /^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?|\[[0-9a-f:]+\](?::[0-9]{1,5})?)$/i;

function hostKey(hostname, port, protocol) {
  const host = String(hostname).toLowerCase();
  const defaultPort = protocol === 'https:' ? '443' : protocol === 'http:' ? '80' : '';
  if (!port || port === defaultPort) return host;
  return `${host}:${port}`;
}

function validatedOrigin(raw, approvedHosts) {
  if (typeof raw !== 'string' || !raw) throw new CuaSpacesMcpError('Cua Spaces MCP endpoint missing');
  let url;
  try { url = new URL(raw); }
  catch { throw new CuaSpacesMcpError('Cua Spaces MCP endpoint invalid'); }
  if (!['/', '/mcp'].includes(url.pathname) || url.search || url.hash ||
    url.username || url.password || !url.hostname) {
    throw new CuaSpacesMcpError('Cua Spaces MCP URL must be an origin or /mcp path without credentials');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new CuaSpacesMcpError('Cua Spaces MCP requires HTTPS except loopback');
  }
  if (!Array.isArray(approvedHosts) || approvedHosts.some((h) =>
    typeof h !== 'string' || !APPROVED_HOST.test(h))) {
    throw new CuaSpacesMcpError('Cua Spaces approved hostnames are invalid');
  }
  if (!loopback) {
    const defaultPort = url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '';
    // 'host:443' on https (or 'host:80' on http) names the same endpoint as the
    // bare host because the URL parser drops the default port; normalize entries
    // the same way so explicit default-port approvals still match.
    const approved = new Set(approvedHosts.map((h) => {
      const entry = h.toLowerCase();
      return defaultPort && entry.endsWith(':' + defaultPort)
        ? entry.slice(0, -(defaultPort.length + 1))
        : entry;
    }));
    const key = hostKey(url.hostname, url.port, url.protocol);
    // Bare hostname only authorizes the protocol default port; non-default needs host:port.
    const allowed = approved.has(key) ||
      (!url.port && approved.has(url.hostname.toLowerCase()));
    if (!allowed) {
      throw new CuaSpacesMcpError('Cua Spaces remote host is not explicitly approved');
    }
  }
  return url.origin + '/mcp';
}

function boundedText(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_INPUT_BYTES ||
    !value || value.includes('\0')) {
    throw new CuaSpacesMcpError('Cua Spaces MCP request body is invalid');
  }
  return value;
}

async function readBody(response, limit) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new CuaSpacesMcpError('Cua Spaces MCP response body unavailable');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > limit) {
        throw new CuaSpacesMcpError('Cua Spaces MCP response exceeds size budget');
      }
      chunks.push(Buffer.from(next.value));
    }
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
  return Buffer.concat(chunks);
}

function parseRpcObject(text) {
  let value;
  try { value = JSON.parse(text); }
  catch { throw new CuaSpacesMcpError('Cua Spaces MCP response is not valid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CuaSpacesMcpError('Cua Spaces MCP response is not a JSON-RPC object');
  }
  return value;
}

// Streamable HTTP responses may contain bounded server notifications before
// the matching JSON-RPC reply. They are informational only: unsolicited server
// requests (with an id) are not admitted as CUA driver capabilities.
async function readRpcResponse(response, limit, expectedId) {
  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    return parseRpcObject((await readBody(response, limit)).toString('utf8'));
  }
  if (!contentType.includes('text/event-stream')) {
    throw new CuaSpacesMcpError('Cua Spaces MCP must return application/json or text/event-stream');
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new CuaSpacesMcpError('Cua Spaces MCP response body unavailable');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let dataLines = [];
  let reply = null;
  let bytes = 0;

  function finishEvent() {
    if (dataLines.length === 0) return;
    const decoded = parseRpcObject(dataLines.join('\n'));
    dataLines = [];
    if (decoded.jsonrpc !== '2.0') {
      throw new CuaSpacesMcpError('Cua Spaces MCP SSE JSON-RPC version mismatch');
    }
    if (typeof decoded.method === 'string') {
      if (Object.hasOwn(decoded, 'id')) {
        throw new CuaSpacesMcpError('Cua Spaces MCP unsolicited server request is not admitted');
      }
      // Notifications are not CUA commands and never grant permissions.
      return;
    }
    if (decoded.id !== expectedId) {
      throw new CuaSpacesMcpError('Cua Spaces MCP SSE response id mismatch');
    }
    if (reply) {
      throw new CuaSpacesMcpError('Cua Spaces MCP returned multiple SSE response events');
    }
    if (!Object.hasOwn(decoded, 'result') && !Object.hasOwn(decoded, 'error')) {
      throw new CuaSpacesMcpError('Cua Spaces MCP SSE event is not a JSON-RPC response');
    }
    reply = decoded;
  }

  function readLine(raw) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith(':')) return;
    if (line === '') {
      finishEvent();
      return;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''));
      return;
    }
    if (/^(event|id|retry):/.test(line)) return;
    throw new CuaSpacesMcpError('Cua Spaces MCP response stream contained an SSE field that is not data-only');
  }

  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        buffered += decoder.decode();
        if (buffered) readLine(buffered);
        finishEvent(); // A final data-only frame does not need a blank line.
        if (!reply) {
          throw new CuaSpacesMcpError('Cua Spaces MCP response stream ended without a JSON response');
        }
        return reply;
      }
      bytes += next.value.byteLength;
      if (bytes > limit) {
        throw new CuaSpacesMcpError('Cua Spaces MCP response exceeds size budget');
      }
      buffered += decoder.decode(next.value, { stream: true });
      let index;
      while ((index = buffered.indexOf('\n')) !== -1) {
        readLine(buffered.slice(0, index));
        buffered = buffered.slice(index + 1);
      }
      // Consume all complete events from this chunk first to reject coalesced
      // duplicate responses. Do not wait for an SSE stream to remain open.
      if (reply) return reply;
    }
  } finally {
    try { await reader.cancel(); } catch { /* stream already closed */ }
  }
}

// Transport only. It never grants input rights, starts a daemon, or migrates profiles.
// Inject this into CuaComputerExtension with a separate operator-owned verifySession.
export class CuaSpacesMcpClient {
  #endpoint;
  #token;
  #fetch;
  #sessionId = null;
  #nextId = 1;
  #busy = false;
  #connected = false;
  #timeoutMs;
  #maxResponseBytes;
  #protocolVersion = null;

  constructor({ url, token, approvedHosts = [], fetchImpl = globalThis.fetch, timeoutMs = 10_000, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES } = {}) {
    this.#endpoint = validatedOrigin(url, approvedHosts);
    if (typeof token !== 'string' || token.trim().length < 20 || /\s/.test(token)) {
      throw new CuaSpacesMcpError('Cua Spaces service bearer is missing or invalid');
    }
    if (typeof fetchImpl !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1000 ||
      timeoutMs > 60_000) {
      throw new CuaSpacesMcpError('Cua Spaces transport or timeout configuration invalid');
    }
    if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 ||
      maxResponseBytes > 512 * 1024 * 1024) {
      throw new CuaSpacesMcpError('Cua Spaces MCP response budget invalid');
    }
    this.#token = token;
    this.#fetch = fetchImpl;
    this.#maxResponseBytes = maxResponseBytes;
    this.#timeoutMs = timeoutMs;
  }

  async #request(method, message = null, { signal } = {}) {
    const headers = {
      Authorization: 'Bearer ' + this.#token,
      Accept: 'application/json, text/event-stream',
    };
    if (this.#sessionId) headers['Mcp-Session-Id'] = this.#sessionId;
    if (this.#protocolVersion) headers['MCP-Protocol-Version'] = this.#protocolVersion;
    if (message !== null) headers['Content-Type'] = 'application/json';
    const localSignal = AbortSignal.timeout(this.#timeoutMs);
    const combined = signal ? AbortSignal.any([localSignal, signal]) : localSignal;
    const request = {
      method, headers, redirect: 'error', signal: combined,
      ...(message === null ? {} : { body: boundedText(JSON.stringify(message)) }),
    };
    let response;
    try {
      response = await this.#fetch(this.#endpoint, request);
    } catch {
      throw new CuaSpacesMcpError('Cua Spaces MCP transport failed; inspect state before retrying', {
        code: 'CUA_SPACES_TRANSPORT_UNVERIFIED', ambiguous: method === 'POST',
      });
    }
    if (response?.status === 404 || response?.status === 401) {
      this.#sessionId = null;
      this.#protocolVersion = null;
      this.#connected = false;
      throw new CuaSpacesMcpError(
        response.status === 404 ? 'Cua Spaces MCP session expired' : 'Cua Spaces MCP bearer rejected',
        { code: response.status === 404 ? 'CUA_SPACES_SESSION_EXPIRED' : 'CUA_SPACES_UNAUTHORIZED' },
      );
    }
    if (response?.status !== 200) {
      throw new CuaSpacesMcpError('Cua Spaces MCP returned unsuccessful HTTP response', {
        code: 'CUA_SPACES_HTTP_ERROR', ambiguous: method === 'POST',
      });
    }
    const minted = response.headers?.get?.('Mcp-Session-Id');
    if (minted && (!SESSION_ID.test(minted) || (this.#sessionId && minted !== this.#sessionId))) {
      this.#sessionId = null;
      this.#protocolVersion = null;
      this.#connected = false;
      throw new CuaSpacesMcpError('Cua Spaces MCP transport session changed unexpectedly');
    }
    // A server can allocate a session before returning malformed initialize JSON.
    // Retain the validated identifier so close() can explicitly release the
    // otherwise orphaned resource, even when protocol attestation fails.
    if (minted && message?.method === 'initialize' && !this.#sessionId) {
      this.#sessionId = minted;
    }
    // A dispatched tools/call may already have applied its effect. Only a
    // definite JSON-RPC error proves the server rejected it; every other
    // post-dispatch failure leaves the outcome unverifiable, so it is marked
    // ambiguous for reconciliation instead of ever being auto-retried.
    const effectCall = message?.method === 'tools/call';
    let decoded;
    try {
      decoded = await readRpcResponse(response, this.#maxResponseBytes, message?.id);
    } catch (error) {
      if (!effectCall) throw error;
      if (error instanceof CuaSpacesMcpError) {
        throw new CuaSpacesMcpError(error.message, { code: error.code, ambiguous: true });
      }
      // A mid-stream transport failure after dispatch is equally unverifiable:
      // surface it as ambiguous instead of an unmarked retryable-looking error.
      throw new CuaSpacesMcpError('Cua Spaces MCP response read failed; effect unverifiable', {
        ambiguous: true,
      });
    }
    if (message && (decoded.jsonrpc !== '2.0' || decoded.id !== message.id)) {
      throw new CuaSpacesMcpError('Cua Spaces MCP response id or version mismatch', {
        ambiguous: effectCall,
      });
    }
    if (decoded.error || !decoded.result || typeof decoded.result !== 'object' ||
      Array.isArray(decoded.result)) {
      // Only a well-formed JSON-RPC error object with no simultaneous result
      // proves the server rejected the dispatched effect; malformed errors or
      // error+result replies leave the outcome unverifiable and ambiguous.
      const definiteRejection =
        decoded.error !== null &&
        typeof decoded.error === 'object' &&
        !Array.isArray(decoded.error) &&
        typeof decoded.error.code === 'number' &&
        typeof decoded.error.message === 'string' &&
        decoded.result == null;
      throw new CuaSpacesMcpError('Cua Spaces MCP returned an error or invalid result', {
        ambiguous: effectCall && !definiteRejection,
      });
    }
    return { result: decoded.result, minted };
  }

  // JSON-RPC notifications carry no id; Streamable HTTP acknowledges them with 202 and no body.
  async #notify(message) {
    const headers = {
      Authorization: 'Bearer ' + this.#token,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'Mcp-Session-Id': this.#sessionId,
      'MCP-Protocol-Version': this.#protocolVersion,
    };
    let response;
    try {
      response = await this.#fetch(this.#endpoint, {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(this.#timeoutMs),
        body: boundedText(JSON.stringify(message)),
      });
    } catch {
      throw new CuaSpacesMcpError('Cua Spaces MCP notification transport failed', {
        code: 'CUA_SPACES_TRANSPORT_UNVERIFIED',
      });
    }
    if (![200, 202, 204].includes(response?.status)) {
      throw new CuaSpacesMcpError('Cua Spaces MCP rejected the initialized notification', {
        code: response?.status === 401 ? 'CUA_SPACES_UNAUTHORIZED' : 'CUA_SPACES_HTTP_ERROR',
      });
    }
    try { await response.body?.cancel?.(); } catch { /* no body to discard */ }
  }

  async connect() {
    if (this.#busy) throw new CuaSpacesMcpError('Cua Spaces MCP client is busy');
    if (this.#connected) throw new CuaSpacesMcpError('Cua Spaces MCP session is already initialized');
    if (this.#sessionId) throw new CuaSpacesMcpError('Cua Spaces MCP requires closing an unverified session before reconnecting');
    this.#busy = true;
    try {
      const init = await this.#request('POST', {
        jsonrpc: '2.0', id: this.#nextId++, method: 'initialize',
        params: {
          protocolVersion: '2025-06-18', capabilities: {},
          clientInfo: { name: 'chefgroep-commander', version: CLIENT_VERSION },
        },
      });
      // Retain the server's reported protocol version even when full identity
      // attestation fails below: the minted session is kept for explicit cleanup,
      // and a strict server still requires MCP-Protocol-Version on that DELETE.
      if (typeof init.result?.protocolVersion === 'string' &&
        PROTOCOL_VERSION.test(init.result.protocolVersion)) {
        this.#protocolVersion = init.result.protocolVersion;
      }
      if (!init.minted || !SESSION_ID.test(init.minted) ||
        init.result.protocolVersion !== '2025-06-18' ||
        init.result.serverInfo?.name !== 'cua-driver' ||
        !init.result.capabilities ||
        typeof init.result.capabilities !== 'object' ||
        Array.isArray(init.result.capabilities) ||
        !init.result.capabilities.tools ||
        typeof init.result.capabilities.tools !== 'object' ||
        Array.isArray(init.result.capabilities.tools)) {
        throw new CuaSpacesMcpError('Cua Spaces MCP identity or protocol not verified');
      }
      this.#sessionId = init.minted;
      this.#protocolVersion = init.result.protocolVersion;
      // MCP lifecycle: the client MUST confirm initialization before normal requests.
      await this.#notify({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const catalog = await this.#request('POST', {
        jsonrpc: '2.0', id: this.#nextId++, method: 'tools/list', params: {},
      });
      const names = new Set((catalog.result.tools || []).map((tool) => tool?.name));
      if (!TOOLS.every((name) => names.has(name))) {
        throw new CuaSpacesMcpError('Cua Spaces MCP required Cua Driver tools are missing');
      }
      this.#connected = true;
      return Object.freeze({
        ready: true, protocol: '2025-06-18',
        driver: 'cua-driver', tools: [...TOOLS],
      });
    } catch (error) {
      // Fail closed for further commands but preserve the known session for DELETE cleanup.
      this.#connected = false;
      throw error;
    } finally {
      this.#busy = false;
    }
  }

  async callTool({ name, arguments: args = {} } = {}, { signal } = {}) {
    if (!this.#connected || !this.#sessionId) {
      throw new CuaSpacesMcpError('Cua Spaces MCP session must be initialized explicitly');
    }
    if (this.#busy) throw new CuaSpacesMcpError('Cua Spaces MCP allows one in-flight request');
    if (!TOOL_SET.has(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
      throw new CuaSpacesMcpError('Cua Spaces MCP requested tool is not admitted');
    }
    this.#busy = true;
    try {
      const result = await this.#request('POST', {
        jsonrpc: '2.0', id: this.#nextId++,
        method: 'tools/call', params: { name, arguments: args },
      }, { signal });
      return result.result;
    } catch (error) {
      // Fail closed for further commands but preserve the known session for DELETE cleanup.
      this.#connected = false;
      throw error;
    } finally {
      this.#busy = false;
    }
  }

  async close() {
    if (this.#busy) throw new CuaSpacesMcpError('Cua Spaces MCP client is busy');
    const session = this.#sessionId;
    this.#connected = false;
    if (!session) return { closed: true, alreadyClosed: true };
    const headers = { Authorization: 'Bearer ' + this.#token, 'Mcp-Session-Id': session };
    if (this.#protocolVersion) headers['MCP-Protocol-Version'] = this.#protocolVersion;
    this.#busy = true;
    try {
      const response = await this.#fetch(this.#endpoint, {
        method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(this.#timeoutMs),
      });
      // 405 means the server does not support explicit DELETE; the session is
      // already unverifiable server-side, so releasing the local id is safe.
      if (![200, 202, 204, 404, 405].includes(response?.status)) {
        throw new Error('unexpected DELETE status');
      }
      this.#sessionId = null; // Clear only after confirmed DELETE/404/405, not an ambiguous error.
      this.#protocolVersion = null;
      return { closed: true };
    } catch {
      // Retain the known session so an operator may retry idempotent DELETE
      // after checking the remote state. Never automatically replay input.
      throw new CuaSpacesMcpError('Cua Spaces MCP end-session could not be verified');
    } finally {
      this.#busy = false;
    }
  }
}

// Read through one descriptor opened with O_NOFOLLOW and re-check it with fstat, so a
// symlink or permission change after the lstat check cannot redirect the bearer read.
function readPrivateFile(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    throw new CuaSpacesMcpError('Cua Spaces MCP bearer file must be private and not a symlink');
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077)) ||
      stat.size > 4096 || stat.size < 20) {
      throw new CuaSpacesMcpError('Cua Spaces MCP bearer file must be private and not a symlink');
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function createCuaSpacesMcpClient({
  env = process.env,
  readFile = readPrivateFile,
  lstat = fs.lstatSync,
  fetchImpl = globalThis.fetch,
  timeoutMs,
  maxResponseBytes,
} = {}) {
  if (env.COMMANDER_CUA_SPACES_MCP !== '1') {
    throw new CuaSpacesMcpError('COMMANDER_CUA_SPACES_MCP=1 must be explicitly enabled');
  }
  const file = env.COMMANDER_CUA_SPACES_BEARER_FILE;
  if (typeof file !== 'string' || !path.isAbsolute(file)) {
    throw new CuaSpacesMcpError('Cua Spaces MCP requires an absolute service bearer file');
  }
  let stat;
  try { stat = lstat(file); }
  catch { throw new CuaSpacesMcpError('Cua Spaces MCP bearer file is unavailable'); }
  if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && (stat.mode & 0o077))) {
    throw new CuaSpacesMcpError('Cua Spaces MCP bearer file must be private and not a symlink');
  }
  if (stat.size > 4096 || stat.size < 20) {
    throw new CuaSpacesMcpError('Cua Spaces MCP bearer file size is invalid');
  }
  const token = String(readFile(file, 'utf8')).trim();
  return new CuaSpacesMcpClient({
    url: env.COMMANDER_CUA_SPACES_MCP_URL,
    approvedHosts: String(env.COMMANDER_CUA_SPACES_APPROVED_HOSTS || '')
      .split(',').map((x) => x.trim()).filter(Boolean),
    token, fetchImpl,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
  });
}
