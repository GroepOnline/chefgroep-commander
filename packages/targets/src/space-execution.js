import { createHash } from 'node:crypto';
import { TargetPolicyError } from './provider.js';

const SANDBOX_ID = /^sbx_[A-Za-z0-9_-]+$/;
const SESSION_ID = /^proc_[A-Za-z0-9_-]+$/;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_FRAME_BYTES = 128 * 1024;

export class SpaceCommandError extends Error {
  constructor(message, { code = 'SPACE_COMMAND_ERROR', ambiguous = false, exitCode = null } = {}) {
    super(message);
    this.name = 'SpaceCommandError';
    this.code = code;
    this.ambiguous = ambiguous;
    this.recoveryRequired = ambiguous;
    this.verified = false;
    this.exitCode = exitCode;
  }
}

function commandError(message, code = 'SPACE_COMMAND_AMBIGUOUS') {
  return new SpaceCommandError(message, { code, ambiguous: true });
}

function requireOrigin(input, name) {
  let url;
  try {
    url = new URL(input);
    if (!['/', ''].includes(url.pathname) || url.username || url.password || url.search || url.hash) {
      throw new Error('not an origin');
    }
    if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      throw new Error('insecure transport');
    }
  } catch {
    throw new TypeError(name + ' must be an HTTPS origin (HTTP permitted only on loopback)');
  }
  return url.origin;
}

function validCommand(command, cwd, timeoutMs) {
  if (!Array.isArray(command) || command.length < 1 || command.length > 32 ||
    command.some((part) => typeof part !== 'string' || !part.length || part.length > 4096 ||
      part.includes('\0') || /[\r\n]/.test(part)) ||
    Buffer.byteLength(JSON.stringify(command)) > 16 * 1024) {
    throw new TargetPolicyError('SPACE command must be bounded, explicit argv');
  }
  if (cwd != null && (typeof cwd !== 'string' || !cwd.startsWith('/') ||
    cwd.length > 256 || cwd.split('/').includes('..') || /[\0\r\n]/.test(cwd))) {
    throw new TargetPolicyError('SPACE command cwd must be a bounded absolute guest path');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
    throw new TargetPolicyError('SPACE command timeout must be between 1000 and 120000 ms');
  }
}

function decodeOutput(value) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw commandError('SPACE command emitted invalid base64 output');
  }
  return Buffer.from(value, 'base64');
}

// SPACE 0.8 commands are started by attaching to SSE, not by POSTing the command.
// The data-plane session token never enters the management client, logs or returned result.
export class SpaceEventStream {
  #fetch;
  #origin;
  #now;
  constructor({
    dataPlaneUrl,
    approvedHosts = [],
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
  } = {}) {
    this.#origin = requireOrigin(dataPlaneUrl, 'SPACE_DATA_PLANE_URL');
    const hostname = new URL(this.#origin).hostname.toLowerCase();
    if (!Array.isArray(approvedHosts) || approvedHosts.some((host) =>
        typeof host !== 'string' || !/^[a-z0-9.-]+$/.test(host))) {
      throw new TypeError('SPACE data-plane approved hostnames must be exact names');
    }
    if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname) &&
        !approvedHosts.map((host) => host.toLowerCase()).includes(hostname)) {
      throw new TypeError('SPACE data-plane host requires explicit approval');
    }
    if (typeof fetchImpl !== 'function' || typeof now !== 'function') {
      throw new TypeError('SPACE data-plane transport and clock are required');
    }
    this.#fetch = fetchImpl;
    this.#now = now;
  }

  async attach({ sessionId, processId, attach, timeoutMs = 30000, maxOutputBytes = MAX_OUTPUT_BYTES } = {}) {
    if (!SESSION_ID.test(sessionId) || !SESSION_ID.test(processId) || !attach ||
      typeof attach !== 'object' || typeof attach.token !== 'string' ||
      !attach.token || /\s/.test(attach.token)) {
      throw commandError('SPACE command attachment identity or session token is invalid');
    }
    if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > MAX_OUTPUT_BYTES) {
      throw new TargetPolicyError('SPACE command output limit must be between 1 and 1048576 bytes');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 150_000) {
      throw new TargetPolicyError('SPACE stream timeout is outside approved bounds');
    }
    const expected = this.#origin + '/v1/sessions/' + sessionId + '/events';
    const source = attach.events_url;
    if (typeof source !== 'string' ||
      (source !== '/v1/sessions/' + sessionId + '/events' && source !== expected)) {
      throw commandError('SPACE attachment URL does not match approved session data-plane origin',
        'SPACE_ATTACH_ORIGIN_MISMATCH');
    }
    if (typeof attach.expires_at !== 'string' || !Number.isFinite(Date.parse(attach.expires_at)) ||
      Date.parse(attach.expires_at) <= this.#now()) {
      throw commandError('SPACE attachment credential has expired', 'SPACE_ATTACH_EXPIRED');
    }
    // SSE uses the session-scoped bearer on the verified origin. WebSocket token_transport
    // metadata does not restrict the documented SSE Authorization header.
    let response;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      response = await this.#fetch(expected, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + attach.token, Accept: 'text/event-stream' },
        redirect: 'error',
        signal,
      });
    } catch {
      throw commandError('SPACE command attach transport failed; reconcile session before retrying');
    }
    if (!response?.ok || !response.body || typeof response.body.getReader !== 'function' ||
      !String(response.headers?.get?.('content-type') || '').toLowerCase().includes('text/event-stream')) {
      throw commandError('SPACE command attach refused or did not return an SSE stream');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let data = [];
    let pendingFrameBytes = 0;
    let bytes = 0;
    let outputBytes = 0;
    let attached = false;
    let completed = false;
    let exitCode = null;
    let frames = 0;
    const stdout = [];
    const stderr = [];
    function processFrame() {
      if (!data.length) return;
      const text = data.join('\n');
      data = [];
      pendingFrameBytes = 0;
      let frame;
      try { frame = JSON.parse(text); } catch { throw commandError('SPACE SSE frame is not valid JSON'); }
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
        throw commandError('SPACE SSE frame is not an object');
      }
      frames += 1;
      if (frames > 5000) throw commandError('SPACE SSE frame budget exceeded');
      if (frame.type === 'error' || frame.type === 'resync_required') {
        throw commandError('SPACE stream reported an error or unreplayable gap');
      }
      if (frame.type === 'attached') {
        if (attached || completed) throw commandError('SPACE stream attached twice or after exit');
        attached = true;
      } else if (frame.type === 'stdout' || frame.type === 'stderr') {
        if (!attached || completed) throw commandError('SPACE output arrived outside attached process');
        const chunk = decodeOutput(frame.data_base64);
        outputBytes += chunk.length;
        if (outputBytes > maxOutputBytes) throw commandError('SPACE output limit exceeded');
        (frame.type === 'stdout' ? stdout : stderr).push(chunk);
      } else if (frame.type === 'process_exited') {
        if (!attached || completed || !Number.isInteger(frame.exit_code)) {
          throw commandError('SPACE process exit is missing or invalid');
        }
        exitCode = frame.exit_code;
        completed = true;
      }
    }
    function parseLine(line) {
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (!line) return processFrame();
      if (line.startsWith(':')) return;
      // SSE event IDs are opaque to this consumer; explicit resync_required is fatal.
      if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) {
        throw commandError('SPACE SSE frame exceeds size limit');
      }
      if (line.startsWith('data:')) {
        const value = line.slice(5).replace(/^ /, '');
        pendingFrameBytes += Buffer.byteLength(value, 'utf8');
        if (pendingFrameBytes > MAX_FRAME_BYTES) {
          throw commandError('SPACE SSE frame exceeds size limit');
        }
        data.push(value);
      }
    }
    try {
      while (true) {
        let next;
        try { next = await reader.read(); }
        catch { throw commandError('SPACE SSE stream interrupted or timed out'); }
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 4 * MAX_OUTPUT_BYTES) throw commandError('SPACE SSE wire budget exceeded');
        buffer += decoder.decode(next.value, { stream: true });
        // The transport may coalesce many small frames into a single read.
        // Enforce limits per unterminated line/event, not on the read chunk.
        let pos;
        while ((pos = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, pos);
          buffer = buffer.slice(pos + 1);
          parseLine(line);
        }
        if (Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) {
          throw commandError('SPACE SSE frame exceeds size limit');
        }
        if (completed) break;
      }
      if (!completed || buffer.trim() || data.length) {
        throw commandError('SPACE command stream closed without a complete process exit');
      }
    } catch (error) {
      if (error instanceof SpaceCommandError) throw error;
      throw commandError('SPACE command stream cannot be verified');
    } finally {
      try { await reader.cancel(); } catch { /* stream may have already closed */ }
    }
    if (exitCode !== 0) throw new SpaceCommandError('SPACE command exited nonzero', { code: 'SPACE_COMMAND_EXIT', exitCode });
    return {
      session_id: sessionId,
      process_id: processId,
      exit_code: 0,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
      output_bytes: outputBytes,
      verified: true,
    };
  }
}

// Inject explicit Commander authorization. This never advertises execution readiness
// nor grants runtime policy from merely having a management API token.
export class SpaceCommandExecutor {
  #client;
  #stream;
  #authorize;
  #now;
  #ledger;
  #maxEntries;
  constructor({ client, stream, authorize, now = () => Date.now(), maxEntries = 1024 } = {}) {
    if (!client || typeof client.command !== 'function' || typeof client.get !== 'function' ||
      !stream || typeof stream.attach !== 'function' || typeof authorize !== 'function' ||
      typeof now !== 'function' ||
      !Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 65536) {
      throw new TypeError('SPACE command executor requires management, data-plane and policy authorization');
    }
    this.#client = client;
    this.#stream = stream;
    this.#authorize = authorize;
    this.#now = now;
    this.#ledger = new Map();
    this.#maxEntries = maxEntries;
  }

  async execute(target, { command, cwd, timeout_ms = 30000, request_id, owner_principal } = {}) {
    validCommand(command, cwd, timeout_ms);
    const id = target?.provider_ref?.id;
    const owner = target?.evidence?.owner_principal;
    const expiry = Date.parse(target?.evidence?.expires_at || '');
    if (!SANDBOX_ID.test(id) || target?.target_id !== 'ephemeral:space:' + id ||
      target?.provider !== 'space' || target?.disposable !== true ||
      !Number.isFinite(expiry) || this.#now() >= expiry ||
      typeof request_id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(request_id) ||
      owner !== owner_principal || typeof owner !== 'string' || !owner) {
      throw new TargetPolicyError('SPACE command requires an owned, unexpired disposable target and request identity');
    }
    const decision = await this.#authorize({
      target_id: target.target_id,
      owner_principal: owner,
      request_id,
      capability: 'sandbox.command',
      command: [...command],
      cwd: cwd ?? null,
      timeout_ms,
    });
    if (decision !== true) throw new TargetPolicyError('SPACE command denied by Commander policy');

    const sandbox = await this.#client.get(id);
    if (sandbox?.sandbox_id !== id || String(sandbox?.status || sandbox?.state).toLowerCase() !== 'running' ||
      sandbox?.metadata?.commander_managed !== 'disposable-v1' ||
      sandbox.metadata.commander_owner !== owner ||
      sandbox.metadata.commander_expires_at !== target.evidence.expires_at ||
      this.#now() >= Date.parse(sandbox.metadata.commander_expires_at)) {
      throw new TargetPolicyError('SPACE sandbox runtime identity, owner, expiry or running state not verified');
    }
    const body = { command: [...command], timeout: Math.ceil(timeout_ms / 1000) + 's', ...(cwd ? { cwd } : {}) };
    // A SPACE request_id binds to exactly one command payload for the life of
    // this process. The remote layer further de-duplicates by the deterministic
    // Idempotency-Key below; this local ledger refuses a *changed* payload
    // under a stable request_id instead of silently running the newer command.
    const fingerprint = createHash('sha256').update(JSON.stringify([
      'commander-space-command-payload-v1', body, timeout_ms,
    ])).digest('hex');
    const ledgerKey = `${owner}\u0000${id}\u0000${request_id}`;
    const previous = this.#ledger.get(ledgerKey);
    if (previous) {
      if (previous.fingerprint !== fingerprint) {
        throw new TargetPolicyError('SPACE command replay changed the original request');
      }
    } else {
      // Evict only entries whose sandbox has expired. Evicting active entries
      // would break the request_id -> payload binding for the life of the
      // process (the documented idempotency invariant); memory stays bounded
      // by expired-sandbox cleanup plus the configured soft cap.
      if (this.#ledger.size >= this.#maxEntries) {
        const nowMs = this.#now();
        for (const [key, value] of [...this.#ledger]) {
          if (value.expiresAt <= nowMs) this.#ledger.delete(key);
          if (this.#ledger.size < this.#maxEntries) break;
        }
      }
      this.#ledger.set(ledgerKey, { fingerprint, expiresAt: expiry });
    }
    const key = createHash('sha256').update(JSON.stringify([
      'commander-space-command-v1', owner, id, request_id,
    ])).digest('hex');
    let result;
    try { result = await this.#client.command(id, body, key); }
    catch (error) {
      if (error?.ambiguous === true || error?.timeout === true) {
        throw commandError('SPACE command creation outcome is unknown; reconcile before replaying');
      }
      throw error;
    }
    if (!SESSION_ID.test(result?.session_id) || !SESSION_ID.test(result?.process_id)) {
      throw commandError('SPACE command create omitted valid session or process IDs');
    }
    return this.#stream.attach({
      sessionId: result.session_id,
      processId: result.process_id,
      attach: result.attach,
      timeoutMs: Math.min(150000, timeout_ms + 15000),
    });
  }
}
