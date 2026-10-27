import fs from 'node:fs';
import path from 'node:path';

const TOOLS = Object.freeze([
  'get_window_state', 'get_desktop_state', 'click', 'type_text', 'verify_state',
]);
const TOOL_SET = new Set(TOOLS);
const SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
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
    const approved = new Set(approvedHosts.map((h) => h.toLowerCase()));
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

// A JSON-RPC response inside an SSE frame is one `data:` field JSON document,
// possibly split across several `data:` lines. Anything else is not accepted.
function parseSseData(dataLines) {
  return parseRpcObject(dataLines.join('\n'));
}

// Streamable HTTP POST responses may arrive as application/json or as a single
// JSON-RPC response inside text/event-stream. Accept only those two shapes,
// then stop reading the stream as soon as one complete response is decoded,
// because POST responses that carry a chat event afterwards are not allowed in
// a request/response MCP call.
async function readRpcResponse(response, limit) {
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
  let bytes = 0;
  function eventHasJson() {
    if (dataLines.length === 0) return null;
    return parseRpcObject(dataLines.join('\n'));
  }
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        return parseSseTrailing(buffered, dataLines);
      }
      bytes += next.value.byteLength;
      if (bytes > limit) {
        throw new CuaSpacesMcpError('Cua Spaces MCP response exceeds size budget');
      }
      buffered += decoder.decode(next.value, { stream: true });
      let index;
      while ((index = buffered.indexOf('\n')) !== -1) {
        let line = buffered.slice(0, index);
        buffered = buffered.slice(index + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.startsWith(':')) continue; // SSE comments never terminate a data event.
        if (line === '') {
          const decoded = eventHasJson(); // Malformed data is a failure, not a skippable event.
          if (decoded) {
            // Reject a second response already present in the same SSE read.
            if (/(?:^|\n)data:/.test(buffered)) {
              throw new CuaSpacesMcpError('Cua Spaces MCP returned multiple SSE response events');
            }
            return decoded;
          }
          dataLines = [];
          continue;
        }
        // Standard SSE metadata fields that are irrelevant for a single
        // request/response cycle are ignored; anything else is rejected.
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
          continue;
        }
        if (/^(event|id|retry):/.test(line)) continue;
        throw new CuaSpacesMcpError('Cua Spaces MCP response stream contained an SSE field that is not data-only');
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* stream already closed */ }
  }
}

function parseSseTrailing(buffered, priorDataLines = []) {
  // The stream ended without a terminator; a final data-only frame still
  // counts as one response, including data split across several lines.
  const lines = [...priorDataLines];
  for (const raw of buffered.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('data:')) {
      lines.push(line.slice(5).replace(/^ /, ''));
      continue;
    }
    if (line.startsWith(':') || /^(event|id|retry):/.test(line)) continue;
    if (line !== '') {
      throw new CuaSpacesMcpError('Cua Spaces MCP response stream contained an SSE field that is not data-only');
    }
  }
  if (lines.length === 0) throw new CuaSpacesMcpError('Cua Spaces MCP response stream ended without a JSON response');
  return parseRpcObject(lines.join('\n'));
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
    const decoded = await readRpcResponse(response, this.#maxResponseBytes);
    if (message && (decoded.jsonrpc !== '2.0' || decoded.id !== message.id)) {
      throw new CuaSpacesMcpError('Cua Spaces MCP response id or version mismatch');
    }
    if (decoded.error || !decoded.result || typeof decoded.result !== 'object' ||
      Array.isArray(decoded.result)) {
      throw new CuaSpacesMcpError('Cua Spaces MCP returned an error or invalid result');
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
          clientInfo: { name: 'chefgroep-commander', version: '0.3.3' },
        },
      });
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
  });
}
