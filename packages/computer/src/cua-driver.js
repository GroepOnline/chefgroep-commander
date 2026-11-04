const ELEMENT_TOKEN = /^(s[0-9a-z]+):([0-9]+)$/;
const SNAPSHOT_ID = /^s[0-9a-z]+$/;
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const ALLOWED_BUTTONS = new Set(['left', 'right', 'middle']);
const DEFAULT_MAX_RESULT_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_SNAPSHOT_AGE_MS = 30_000;
const DEFAULT_MAX_CONCURRENT = 1;

export class CuaComputerPolicyError extends Error {
  constructor(message, { code = 'CUA_POLICY_DENIED' } = {}) {
    super(message);
    this.name = 'CuaComputerPolicyError';
    this.code = code;
    this.verified = false;
  }
}

export class CuaComputerDriverError extends Error {
  constructor(message, { code = 'CUA_DRIVER_ERROR', ambiguous = false, timeout = false } = {}) {
    super(message);
    this.name = 'CuaComputerDriverError';
    this.code = code;
    this.ambiguous = ambiguous;
    this.timeout = timeout;
    this.verified = false;
  }
}

export class CuaComputerTimeoutError extends CuaComputerDriverError {
  constructor(message = 'Cua Driver operation timed out', { ambiguous = false } = {}) {
    super(message, { code: 'CUA_DRIVER_TIMEOUT', ambiguous, timeout: true });
    this.name = 'CuaComputerTimeoutError';
  }
}

export class CuaComputerAmbiguousError extends CuaComputerDriverError {
  constructor(message = 'Cua Driver returned an ambiguous action result') {
    super(message, { code: 'CUA_AMBIGUOUS_RESULT', ambiguous: true, timeout: false });
    this.name = 'CuaComputerAmbiguousError';
  }
}

function nonempty(value, key) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(key + ' must be non-empty text');
  }
  return value.trim();
}

function windowArgs({ pid, window_id }) {
  if (
    !Number.isSafeInteger(pid) ||
    pid < 1 ||
    !Number.isSafeInteger(window_id) ||
    window_id < 1
  ) {
    throw new CuaComputerPolicyError('Cua Driver requires an explicit pid and window_id');
  }
  return { pid, window_id };
}

function parseElementToken(elementToken) {
  if (typeof elementToken !== 'string') {
    throw new CuaComputerPolicyError('Cua action needs an observed element_token');
  }
  const match = ELEMENT_TOKEN.exec(elementToken);
  if (!match) {
    throw new CuaComputerPolicyError('Cua action needs an observed element_token');
  }
  return {
    snapshotId: match[1],
    elementIndex: Number(match[2]),
    token: elementToken,
  };
}

function validateDriverResult(result, { pid = null, window_id = null, isMutation = false, isVerification = false } = {}) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    if (isMutation) {
      throw new CuaComputerAmbiguousError('Cua Driver returned a non-object mutation response');
    }
    throw new CuaComputerDriverError('Cua Driver returned an invalid response');
  }
  if (result.isError === true) {
    throw new CuaComputerDriverError('Cua Driver rejected the operation');
  }
  const structured = result.structuredContent;
  if (structured !== undefined && (!structured || typeof structured !== 'object' || Array.isArray(structured))) {
    if (isMutation) {
      throw new CuaComputerAmbiguousError('Cua Driver returned malformed structuredContent on mutation');
    }
    throw new CuaComputerDriverError('Cua Driver returned malformed structuredContent');
  }
  if (isVerification && !structured) {
    throw new CuaComputerDriverError('Cua Driver returned no structured window verification result');
  }
  if (structured) {
    const status = typeof structured.status === 'string' ? structured.status.toLowerCase() : '';
    if (structured.ambiguous === true || status === 'ambiguous' || status === 'unknown') {
      throw new CuaComputerAmbiguousError('Cua Driver reported an ambiguous operation state');
    }
    if (structured.ok === false || structured.applied === false || ['error', 'failed', 'denied'].includes(status)) {
      throw new CuaComputerDriverError('Cua Driver rejected the operation');
    }
    const targetObj = structured.target && typeof structured.target === 'object' ? structured.target : structured;
    if (pid !== null && targetObj.pid !== undefined && targetObj.pid !== pid) {
      throw new CuaComputerDriverError('Cua Driver response pid does not match requested window');
    }
    if (window_id !== null && targetObj.window_id !== undefined && targetObj.window_id !== window_id) {
      throw new CuaComputerDriverError('Cua Driver response window_id does not match requested window');
    }
    if (isVerification && (status !== 'satisfied' || structured.stable !== true)) {
      throw new CuaComputerDriverError('Cua Driver window verification was not stably satisfied');
    }
  } else if (!Array.isArray(result.content) || result.content.length === 0) {
    if (isMutation) {
      throw new CuaComputerAmbiguousError('Cua Driver returned an empty mutation response');
    }
    throw new CuaComputerDriverError('Cua Driver returned an empty response');
  }
}

// An operator-owned, already authorized MCP client must be injected.
// No daemon spawning, existing-profile grant, generic run_script or unrestricted mode.
export class CuaComputerExtension {
  #mcpClient;
  #authorize;
  #verifySession;
  #sessionsByWindow = new Map();
  #now;
  #timeoutMs;
  #maxResultBytes;
  #maxSnapshotAgeMs;
  #maxConcurrent;
  #inFlight = 0;
  #snapshotsByWindow = new Map();
  #snapshotsById = new Map();

  constructor({
    targetId,
    mcpClient,
    authorize,
    verifySession,
    now = () => Date.now(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResultBytes = DEFAULT_MAX_RESULT_BYTES,
    maxSnapshotAgeMs = DEFAULT_MAX_SNAPSHOT_AGE_MS,
    maxConcurrent = DEFAULT_MAX_CONCURRENT,
  } = {}) {
    this.targetId = nonempty(targetId, 'targetId');
    if (!mcpClient || typeof mcpClient.callTool !== 'function') {
      throw new TypeError('Cua extension needs an operator-owned MCP client');
    }
    if (typeof authorize !== 'function') {
      throw new TypeError('Cua extension needs a policy authorizer');
    }
    if (typeof verifySession !== 'function') {
      throw new TypeError('Cua extension needs an operator-owned GUI session verifier');
    }
    if (typeof now !== 'function') {
      throw new TypeError('Cua extension now clock must be a function');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 60_000) {
      throw new TypeError('Cua timeoutMs must be an integer between 10 and 60000');
    }
    if (!Number.isInteger(maxResultBytes) || maxResultBytes < 256 || maxResultBytes > DEFAULT_MAX_RESULT_BYTES) {
      throw new TypeError('Cua maxResultBytes must be an integer between 256 and 8388608');
    }
    if (!Number.isInteger(maxSnapshotAgeMs) || maxSnapshotAgeMs < 100 || maxSnapshotAgeMs > 300_000) {
      throw new TypeError('Cua maxSnapshotAgeMs must be an integer between 100 and 300000');
    }
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 4) {
      throw new TypeError('Cua maxConcurrent must be an integer between 1 and 4');
    }
    this.#mcpClient = mcpClient;
    this.#authorize = authorize;
    this.#verifySession = verifySession;
    this.#now = now;
    this.#timeoutMs = timeoutMs;
    this.#maxResultBytes = maxResultBytes;
    this.#maxSnapshotAgeMs = maxSnapshotAgeMs;
    this.#maxConcurrent = maxConcurrent;
  }

  #windowKey(pid, window_id) {
    return `${pid}:${window_id}`;
  }

  #recordSnapshot({ pid, window_id, result }) {
    const structured = result?.structuredContent;
    let snapshotId = structured?.snapshot_id ?? result?.snapshot_id ?? null;
    let elements = null;
    if (Array.isArray(structured?.elements)) {
      elements = new Set();
      for (const el of structured.elements) {
        const token = typeof el === 'string' ? el : el?.element_token ?? el?.token;
        if (typeof token === 'string') {
          const parsed = parseElementToken(token);
          if (snapshotId === null) snapshotId = parsed.snapshotId;
          if (parsed.snapshotId !== snapshotId) {
            throw new CuaComputerDriverError('Cua Driver returned inconsistent element snapshot tokens');
          }
          elements.add(parsed.token);
        }
      }
    }
    if (snapshotId !== null && (typeof snapshotId !== 'string' || !SNAPSHOT_ID.test(snapshotId))) {
      throw new CuaComputerDriverError('Cua Driver returned an invalid snapshot_id');
    }
    if (snapshotId === null) return null;

    const key = this.#windowKey(pid, window_id);
    const previous = this.#snapshotsByWindow.get(key);
    if (previous) {
      this.#snapshotsById.delete(previous.snapshotId);
    }
    const existingOwner = this.#snapshotsById.get(snapshotId);
    if (existingOwner && (existingOwner.pid !== pid || existingOwner.window_id !== window_id)) {
      throw new CuaComputerDriverError('Cua Driver reused a snapshot_id across different windows');
    }
    const record = {
      snapshotId,
      target_id: this.targetId,
      pid,
      window_id,
      observedAt: this.#now(),
      elements,
      consumedActions: new Set(),
      inFlightActions: new Set(),
    };
    this.#snapshotsByWindow.set(key, record);
    this.#snapshotsById.set(snapshotId, record);
    return snapshotId;
  }

  #validateBoundSnapshot({ pid, window_id, snapshot_id, element_token, action }) {
    const parsed = parseElementToken(element_token);
    if (snapshot_id !== undefined && snapshot_id !== parsed.snapshotId) {
      throw new CuaComputerPolicyError('Cua snapshot_id does not match element_token');
    }
    const byId = this.#snapshotsById.get(parsed.snapshotId);
    if (byId && (byId.pid !== pid || byId.window_id !== window_id || byId.target_id !== this.targetId)) {
      throw new CuaComputerPolicyError('Cua snapshot is bound to a different window or target');
    }
    const key = this.#windowKey(pid, window_id);
    const active = this.#snapshotsByWindow.get(key);
    if (!active) {
      throw new CuaComputerPolicyError('Cua input requires an observed window snapshot for the target window');
    }
    if (active.snapshotId !== parsed.snapshotId) {
      throw new CuaComputerPolicyError('Cua element_token does not match the current window snapshot');
    }
    if (this.#now() - active.observedAt > this.#maxSnapshotAgeMs) {
      this.#snapshotsByWindow.delete(key);
      this.#snapshotsById.delete(active.snapshotId);
      throw new CuaComputerPolicyError('Cua window snapshot has expired; observe window again before acting');
    }
    if (active.elements !== null && !active.elements.has(parsed.token)) {
      throw new CuaComputerPolicyError('Cua element_token is not present in the observed window snapshot');
    }
    const actionKey = `${action}:${parsed.token}`;
    if (active.consumedActions.has(actionKey) || active.inFlightActions.has(actionKey)) {
      throw new CuaComputerPolicyError('Cua sensitive input action cannot be repeated without a fresh snapshot');
    }
    active.inFlightActions.add(actionKey);
    return { snapshot: active, snapshotId: parsed.snapshotId, actionKey };
  }

  #invalidateWindowSnapshot(pid, window_id) {
    if (pid == null || window_id == null) return;
    const key = this.#windowKey(pid, window_id);
    const active = this.#snapshotsByWindow.get(key);
    if (active) {
      this.#snapshotsById.delete(active.snapshotId);
      this.#snapshotsByWindow.delete(key);
    }
    this.#sessionsByWindow.delete(key);
  }

  async #call({
    target_id,
    name,
    action,
    args,
    capability,
    context = {},
    isMutation = false,
    isVerification = false,
  }) {
    if (target_id !== this.targetId) {
      throw new CuaComputerPolicyError('Cua target mismatch');
    }
    if (this.#inFlight >= this.#maxConcurrent) {
      throw new CuaComputerPolicyError('Cua concurrent call limit exceeded');
    }
    this.#inFlight += 1;
    try {
      const authContext = {
        target_id,
        capability,
        tool: name,
        action,
        window:
          context.pid != null && context.window_id != null
            ? { pid: context.pid, window_id: context.window_id }
            : null,
        pid: context.pid ?? null,
        window_id: context.window_id ?? null,
        display_id: context.display_id ?? null,
        snapshot_id: context.snapshot_id ?? null,
        element_token: context.element_token ?? null,
        delivery_mode: context.delivery_mode ?? null,
        ...(context.text_length != null ? { text_length: context.text_length } : {}),
      };
      // The driver-provided session label is NOT a grant. Only the trusted
      // operator-side verifier can attest consent and exact target/window scope.
      let session;
      try {
        session = await this.#verifySession(Object.freeze({ ...authContext }));
      } catch {
        throw new CuaComputerPolicyError('Cua GUI session attestation failed');
      }
      const expires = typeof session?.expires_at === 'string' ? Date.parse(session.expires_at) : NaN;
      if (session?.authorized !== true || session.target_id !== this.targetId ||
        typeof session.session_id !== 'string' ||
        !/^[A-Za-z0-9._:-]{1,128}$/.test(session.session_id) ||
        !Number.isFinite(expires) || expires <= this.#now() ||
        !Array.isArray(session.capabilities) || !session.capabilities.includes(capability) ||
        (context.pid != null && (session.pid !== context.pid || session.window_id !== context.window_id)) ||
        (context.display_id != null && session.display_id !== context.display_id)) {
        throw new CuaComputerPolicyError('Cua GUI consent or exact window/session binding is not verified');
      }
      const windowKey = context.pid != null ? this.#windowKey(context.pid, context.window_id) : null;
      if (windowKey && isMutation && this.#sessionsByWindow.get(windowKey) !== session.session_id) {
        this.#invalidateWindowSnapshot(context.pid, context.window_id);
        throw new CuaComputerPolicyError('Cua input session differs from observed window session');
      }
      if (windowKey && action === 'observe_window') {
        const previous = this.#sessionsByWindow.get(windowKey);
        if (previous && previous !== session.session_id) {
          this.#invalidateWindowSnapshot(context.pid, context.window_id);
        }
      }
      const boundContext = { ...authContext, gui_session_id: session.session_id };
      if ((await this.#authorize(Object.freeze(boundContext))) !== true) {
        throw new CuaComputerPolicyError('Cua action denied by Commander policy');
      }
      if (expires <= this.#now()) {
        throw new CuaComputerPolicyError('Cua GUI session attestation expired before dispatch');
      }

      const controller = new AbortController();
      let timer = null;
      let result;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new CuaComputerTimeoutError('Cua Driver operation timed out', { ambiguous: isMutation }));
          }, this.#timeoutMs);
        });
        result = await Promise.race([
          Promise.resolve(this.#mcpClient.callTool({ name, arguments: { ...args, session: session.session_id } }, { signal: controller.signal })),
          timeoutPromise,
        ]);
      } catch (error) {
        if (isMutation) {
          this.#invalidateWindowSnapshot(context.pid, context.window_id);
        }
        if (error instanceof CuaComputerDriverError) throw error;
        if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw new CuaComputerTimeoutError('Cua Driver operation timed out', { ambiguous: isMutation });
        }
        if (isMutation) {
          throw new CuaComputerAmbiguousError('Cua Driver transport failed during input action');
        }
        throw new CuaComputerDriverError('Cua Driver transport failed');
      } finally {
        if (timer !== null) clearTimeout(timer);
      }

      let serialized;
      try {
        serialized = JSON.stringify(result);
      } catch {
        if (isMutation) {
          this.#invalidateWindowSnapshot(context.pid, context.window_id);
          // The mutation was dispatched and returned; only its result is
          // unverifiable. Surface ambiguity so callers reconcile before retry.
          throw new CuaComputerAmbiguousError(
            'Cua Driver mutation returned a non-serializable response'
          );
        }
        throw new CuaComputerDriverError('Cua Driver returned a non-serializable response');
      }
      if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > this.#maxResultBytes) {
        if (isMutation) {
          this.#invalidateWindowSnapshot(context.pid, context.window_id);
          throw new CuaComputerAmbiguousError(
            'Cua mutation result exceeds the bounded result size'
          );
        }
        throw new CuaComputerDriverError('Cua response exceeds the bounded result size');
      }

      try {
        validateDriverResult(result, {
          pid: context.pid ?? null,
          window_id: context.window_id ?? null,
          isMutation,
          isVerification,
        });
      } catch (error) {
        if (isMutation) this.#invalidateWindowSnapshot(context.pid, context.window_id);
        throw error;
      }

      if (windowKey && action === 'observe_window') this.#sessionsByWindow.set(windowKey, session.session_id);
      return result;
    } finally {
      this.#inFlight -= 1;
    }
  }

  async observeWindow({ target_id, pid, window_id, query = '', max_elements = 50 } = {}) {
    const win = windowArgs({ pid, window_id });
    if (
      typeof query !== 'string' ||
      query.length > 200 ||
      !Number.isInteger(max_elements) ||
      max_elements < 1 ||
      max_elements > 100
    ) {
      throw new CuaComputerPolicyError('Cua window observation must be bounded');
    }
    const result = await this.#call({
      target_id,
      name: 'get_window_state',
      action: 'observe_window',
      args: { ...win, query, max_elements },
      capability: 'desktop.observe',
      context: { ...win },
    });
    this.#recordSnapshot({ ...win, result });
    return result;
  }

  async observeDesktop({ target_id, display_id = 'primary' } = {}) {
    if (display_id !== 'primary') {
      throw new CuaComputerPolicyError('Cua desktop display is not approved');
    }
    return this.#call({
      target_id,
      name: 'get_desktop_state',
      action: 'observe_desktop',
      args: { display_id },
      capability: 'desktop.observe',
      context: { display_id },
    });
  }

  async click(input = {}) {
    const {
      target_id,
      pid,
      window_id,
      snapshot_id,
      element_token,
      button = 'left',
      click_count = 1,
      delivery_mode = 'background',
      x,
      y,
    } = input;
    const win = windowArgs({ pid, window_id });
    if (x !== undefined || y !== undefined) {
      throw new CuaComputerPolicyError('Cua raw coordinate click is forbidden; use an observed element_token');
    }
    if (delivery_mode !== 'background') {
      throw new CuaComputerPolicyError('Cua input delivery_mode must be background');
    }
    if (!ALLOWED_BUTTONS.has(button) || ![1, 2].includes(click_count)) {
      throw new CuaComputerPolicyError('Cua click button or click_count is not allowed');
    }
    const bound = this.#validateBoundSnapshot({
      ...win,
      snapshot_id,
      element_token,
      action: 'click',
    });
    try {
      const callArgs = {
        target: { kind: 'window', ...win },
        element_token,
        delivery_mode: 'background',
        ...(button !== 'left' ? { button } : {}),
        ...(click_count !== 1 ? { count: click_count } : {}),
      };
      const result = await this.#call({
        target_id,
        name: 'click',
        action: 'click',
        args: callArgs,
        capability: 'desktop.input',
        context: {
          ...win,
          snapshot_id: bound.snapshotId,
          element_token,
          delivery_mode: 'background',
        },
        isMutation: true,
      });
      bound.snapshot.consumedActions.add(bound.actionKey);
      return result;
    } finally {
      bound.snapshot.inFlightActions.delete(bound.actionKey);
    }
  }

  async typeText(input = {}) {
    const {
      target_id,
      pid,
      window_id,
      snapshot_id,
      element_token,
      text,
      delivery_mode = 'background',
    } = input;
    const win = windowArgs({ pid, window_id });
    if (delivery_mode !== 'background') {
      throw new CuaComputerPolicyError('Cua input delivery_mode must be background');
    }
    if (
      typeof text !== 'string' ||
      !text.length ||
      text.length > 1000 ||
      CONTROL_CHARS.test(text)
    ) {
      throw new CuaComputerPolicyError('Cua typing needs a bounded text and observed element_token');
    }
    const bound = this.#validateBoundSnapshot({
      ...win,
      snapshot_id,
      element_token,
      action: 'type_text',
    });
    try {
      const callArgs = {
        target: { kind: 'window', ...win },
        element_token,
        text,
        delivery_mode: 'background',
      };
      const result = await this.#call({
        target_id,
        name: 'type_text',
        action: 'type_text',
        args: callArgs,
        capability: 'desktop.input',
        context: {
          ...win,
          snapshot_id: bound.snapshotId,
          element_token,
          delivery_mode: 'background',
          text_length: text.length,
        },
        isMutation: true,
      });
      bound.snapshot.consumedActions.add(bound.actionKey);
      return result;
    } finally {
      bound.snapshot.inFlightActions.delete(bound.actionKey);
    }
  }

  async verifyWindow({ target_id, pid, window_id, expect } = {}) {
    const win = windowArgs({ pid, window_id });
    if (
      !Array.isArray(expect) ||
      expect.length < 1 ||
      expect.length > 8 ||
      expect.some((predicate) => !predicate || typeof predicate !== 'object' || Array.isArray(predicate))
    ) {
      throw new CuaComputerPolicyError('Cua verification needs one to eight structured predicates');
    }
    return this.#call({
      target_id,
      name: 'verify_state',
      action: 'verify_window',
      args: { ...win, expect },
      capability: 'desktop.observe',
      context: { ...win },
      isVerification: true,
    });
  }
}
