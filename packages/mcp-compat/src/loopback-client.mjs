// First-party Commander gateway transport. No donor runtime or service startup.
export const MAX_TIMEOUT_MS = 310_000;
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export class McpClientError extends Error {
  constructor(code, rpcError = null) {
    super(code);
    this.name = 'McpClientError';
    this.code = code;
    this.rpcError = rpcError;
  }
}

function timeout(value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMEOUT_MS)
    throw new McpClientError('http_invalid_timeout');
  return value;
}

function safeRpcError(error, token) {
  // A syntactically plausible upstream code is still untrusted text. Only the
  // policy-denial category has evidence semantics; discard messages, arbitrary
  // data, extra fields and nested details rather than relying on token patterns.
  const categories = error.data?.code === 'POLICY_DENIED'
    ? ['POLICY_DENIED', 'http_rpc_error', 'RPC_FAILED', '?']
    : ['http_rpc_error', 'RPC_FAILED', '?'];
  // Even a configured token equal to a known category must not be reflected.
  const category = categories.find((value) => !token || !value.includes(token));
  return { code: error.code, message: category, data: { code: category } };
}

function loopbackUrl(value) {
  let url;
  try {
    if (typeof value !== 'string' || !value || value.includes('?') || value.includes('#'))
      throw new Error();
    url = new URL(value);
  } catch {
    throw new McpClientError('commander_url_invalid');
  }
  if (url.username || url.password || url.search || url.hash)
    throw new McpClientError('commander_url_invalid');
  if (url.protocol !== 'http:') throw new McpClientError('commander_url_must_use_http');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new McpClientError('commander_url_not_loopback');
  // Do not let a hosts/DNS override turn the allowed localhost name into egress.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url;
}

export class HttpMcpClient {
  constructor(url, { timeoutMs = 10_000, token = process.env.COMMANDER_MCP_TOKEN } = {}) {
    this.url = loopbackUrl(url);
    this.timeoutMs = timeout(timeoutMs);
    if (token !== undefined && (typeof token !== 'string' || /[\r\n]/.test(token)))
      throw new McpClientError('http_invalid_token');
    this.token = token || null;
    this.sessionId = null;
    this.id = 0;
    this.controllers = new Set();
    this.closed = false;
  }

  async request(message, { timeoutMs = this.timeoutMs } = {}) {
    if (this.closed) throw new McpClientError('http_client_closed');
    timeout(timeoutMs);
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let reader;
    try {
      const response = await fetch(this.url, {
        method: 'POST', headers, body: JSON.stringify(message),
        redirect: 'error', signal: controller.signal,
      });
      // Keep the deadline armed until the *entire* bounded body has arrived.
      const chunks = [];
      let size = 0;
      reader = response.body?.getReader();
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_RESPONSE_BYTES) throw new McpClientError('http_response_too_large');
          chunks.push(Buffer.from(value));
        }
      }
      if (!response.ok) throw new McpClientError(`http_${response.status}`);
      const notification = !Object.hasOwn(message, 'id');
      if (notification) return null;
      let json;
      try { json = JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
      catch { throw new McpClientError('http_invalid_json'); }
      if (!json || json.jsonrpc !== '2.0' || json.id !== message.id ||
          Object.hasOwn(json, 'error') === Object.hasOwn(json, 'result'))
        throw new McpClientError('http_invalid_rpc_response');
      if (Object.hasOwn(json, 'error')) {
        if (!json.error || typeof json.error !== 'object' || !Number.isInteger(json.error.code) ||
            typeof json.error.message !== 'string')
          throw new McpClientError('http_invalid_rpc_response');
        return { jsonrpc: '2.0', id: json.id, error: safeRpcError(json.error, this.token) };
      }
      const session = response.headers.get('mcp-session-id');
      if (session && (session.length > 256 || !/^[\x21-\x7e]+$/.test(session)))
        throw new McpClientError('http_invalid_session');
      if (message.method === 'initialize') this.sessionId = session;
      return json;
    } catch (error) {
      if (controller.signal.aborted)
        throw new McpClientError(this.closed ? 'http_client_closed' : 'http_probe_timeout');
      if (error instanceof McpClientError) throw error;
      // Never forward fetch errors, URLs, headers, tokens or response text.
      throw new McpClientError('http_transport_failed');
    } finally {
      controller.abort();
      reader?.releaseLock();
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  async call(method, params = {}, options = {}) {
    const json = await this.request({ jsonrpc: '2.0', id: ++this.id, method, params }, options);
    if (json.error) {
      throw new McpClientError(json.error.data.code, json.error);
    }
    return json.result;
  }

  resetSession() {
    this.sessionId = null;
  }

  async reconnect() {
    this.resetSession();
    return this.initialize();
  }

  initialize() {
    return this.call('initialize', {
      protocolVersion: '2025-06-18', capabilities: {},
      clientInfo: { name: 'commander-canary-http', version: '1' },
    });
  }

  close() {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
  }
}
