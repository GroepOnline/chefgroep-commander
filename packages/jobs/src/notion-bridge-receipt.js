import os from 'node:os';

const TERMINAL_STATES = new Set([
  'exited',
  'signaled',
  'failed',
  'timeout',
  'cancelled',
  'done',
  'rejected',
]);

/**
 * Emit a best-effort, fail-soft receipt to notion-bridge (/ingest) on terminal job/task states.
 * Never throws or blocks caller execution.
 */
export function emitNotionBridgeReceipt(event, options = {}) {
  const bridgeUrl = (options.bridgeUrl ?? process.env.NOTION_BRIDGE_URL ?? '').trim();
  if (!bridgeUrl || !event || !TERMINAL_STATES.has(event.state)) {
    return false;
  }

  const clientId = (options.clientId ?? process.env.CF_ACCESS_CLIENT_ID ?? '').trim();
  const clientSecret = (options.clientSecret ?? process.env.CF_ACCESS_CLIENT_SECRET ?? '').trim();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return false;
  }

  const headers = { 'Content-Type': 'application/json' };
  if (clientId && clientSecret) {
    headers['CF-Access-Client-Id'] = clientId;
    headers['CF-Access-Client-Secret'] = clientSecret;
  }

  const kind = event.kind || 'job';
  const id = event.id || 'unknown';
  const payload = {
    source: 'agent',
    title: `commander ${kind} ${id}: ${event.state}${event.reason ? ` (${event.reason})` : ''}`,
    dedupe_key: `commander:${kind}:${id}:${event.state}`,
    host: options.host ?? os.hostname(),
    repo: options.repo ?? 'chefgroep-commander',
  };

  try {
    Promise.resolve(
      fetchImpl(bridgeUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(3000) : undefined,
      })
    ).catch(() => {});
    return true;
  } catch {
    return false;
  }
}
