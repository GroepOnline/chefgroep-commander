const ELEMENT_TOKEN = /^s[0-9a-z]+:[0-9]+$/;
const MAX_RESULT_BYTES = 8 * 1024 * 1024;

export class CuaComputerPolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CuaComputerPolicyError';
  }
}

export class CuaComputerDriverError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CuaComputerDriverError';
  }
}

function nonempty(value, key) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(key + ' must be non-empty text');
  }
  return value.trim();
}

function windowArgs({ pid, window_id }) {
  if (!Number.isSafeInteger(pid) || pid < 1 ||
    !Number.isSafeInteger(window_id) || window_id < 1) {
    throw new CuaComputerPolicyError('Cua Driver requires an explicit pid and window_id');
  }
  return { pid, window_id };
}

// An operator-owned, already authorized MCP client must be injected.
// No daemon spawning, existing-profile grant, generic run_script or unrestricted mode.
export class CuaComputerExtension {
  #mcpClient;
  #authorize;
  constructor({ targetId, mcpClient, authorize } = {}) {
    this.targetId = nonempty(targetId, 'targetId');
    if (!mcpClient || typeof mcpClient.callTool !== 'function') {
      throw new TypeError('Cua extension needs an operator-owned MCP client');
    }
    if (typeof authorize !== 'function') throw new TypeError('Cua extension needs a policy authorizer');
    this.#mcpClient = mcpClient;
    this.#authorize = authorize;
  }

  async #call({ target_id, name, args, capability }) {
    if (target_id !== this.targetId) throw new CuaComputerPolicyError('Cua target mismatch');
    if (await this.#authorize({ target_id, capability, tool: name }) !== true) {
      throw new CuaComputerPolicyError('Cua action denied by Commander policy');
    }
    const result = await this.#mcpClient.callTool({ name, arguments: args });
    if (!result || result.isError === true || result.structuredContent?.ok === false) {
      throw new CuaComputerDriverError('Cua Driver rejected the operation');
    }
    const size = Buffer.byteLength(JSON.stringify(result), 'utf8');
    if (size > MAX_RESULT_BYTES) {
      throw new CuaComputerDriverError('Cua response exceeds the bounded result size');
    }
    return result;
  }

  async observeWindow({ target_id, pid, window_id, query = '', max_elements = 50 }) {
    if (typeof query !== 'string' || query.length > 200 ||
      !Number.isInteger(max_elements) || max_elements < 1 || max_elements > 100) {
      throw new CuaComputerPolicyError('Cua window observation must be bounded');
    }
    return this.#call({
      target_id, name: 'get_window_state',
      args: { ...windowArgs({ pid, window_id }), query, max_elements },
      capability: 'desktop.observe',
    });
  }

  async observeDesktop({ target_id, display_id = 'primary' }) {
    if (display_id !== 'primary') throw new CuaComputerPolicyError('Cua desktop display is not approved');
    return this.#call({
      target_id, name: 'get_desktop_state',
      args: { display_id },
      capability: 'desktop.observe',
    });
  }

  async click({ target_id, pid, window_id, element_token }) {
    if (typeof element_token !== 'string' || !ELEMENT_TOKEN.test(element_token)) {
      throw new CuaComputerPolicyError('Cua click needs an observed element_token');
    }
    return this.#call({
      target_id, name: 'click',
      args: { target: { kind: 'window', ...windowArgs({ pid, window_id }) }, element_token, delivery_mode: 'background' },
      capability: 'desktop.input',
    });
  }

  async typeText({ target_id, pid, window_id, element_token, text }) {
    if (typeof element_token !== 'string' || !ELEMENT_TOKEN.test(element_token) ||
      typeof text !== 'string' || !text.length || text.length > 1000) {
      throw new CuaComputerPolicyError('Cua typing needs a bounded text and observed element_token');
    }
    return this.#call({
      target_id, name: 'type_text',
      args: { target: { kind: 'window', ...windowArgs({ pid, window_id }) }, element_token, text, delivery_mode: 'background' },
      capability: 'desktop.input',
    });
  }

  async verifyWindow({ target_id, pid, window_id, expect }) {
    if (typeof expect !== 'string' || !expect || expect.length > 500) {
      throw new CuaComputerPolicyError('Cua verification needs a bounded expectation');
    }
    return this.#call({
      target_id, name: 'verify_state',
      args: { ...windowArgs({ pid, window_id }), expect },
      capability: 'desktop.observe',
    });
  }
}
