export const DEFAULT_MCP_BATCH_CONCURRENCY = 8;

function validJsonRpcId(id) {
  return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

function defaultUnexpectedError(item) {
  return {
    jsonrpc: '2.0',
    id: validJsonRpcId(item?.id) ? item.id : null,
    error: { code: -32603, message: 'Internal error' },
  };
}

/**
 * Validates the gateway `batchConcurrency` option.
 * Defaults to 8 when omitted; rejects non-integers and values < 1.
 */
export function normalizeBatchConcurrency(raw) {
  if (raw === undefined) return DEFAULT_MCP_BATCH_CONCURRENCY;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new RangeError('batchConcurrency must be a positive integer');
  }
  return raw;
}

/**
 * Derives the principal-scoped idempotency serialization key for a
 * `machine.run` JSON-RPC item, matching `server.mjs` cache keys.
 * Returns `null` when the item has no shared idempotency identity.
 */
export function mcpBatchIdempotencyKey(item, identity = null) {
  if (!item || item.method !== 'tools/call' || item.params?.name !== 'machine.run') {
    return null;
  }
  const args = item.params?.arguments;
  if (!args || typeof args !== 'object') return null;
  const prefix =
    identity?.kind === 'oauth' && typeof identity?.principal?.id === 'string'
      ? `${identity.principal.id}:`
      : '';
  if (typeof args.idempotency_key === 'string' && args.idempotency_key) {
    return `${prefix}idempotency:${args.idempotency_key}`;
  }
  if (typeof args.request_id === 'string' && args.request_id) {
    return `${prefix}request:${args.request_id}`;
  }
  return null;
}

/**
 * Creates a keyed async serializer so concurrent operations sharing a non-null
 * key execute strictly one after another while distinct keys run concurrently.
 */
export function createKeyedSerializer() {
  const tails = new Map();
  return async function serializeByKey(key, fn) {
    if (key == null) return fn();
    const prev = tails.get(key) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    tails.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (tails.get(key) === tail) {
        tails.delete(key);
      }
    }
  };
}

/**
 * Executes an MCP JSON-RPC batch with `initializeMessage` awaited strictly
 * before any sibling starts, then dispatches remaining items through a
 * bounded-concurrency worker pool while serializing items that share an
 * idempotency key and preserving deterministic reply order.
 */
export async function executeMcpBatch({
  items,
  initializeMessage = null,
  concurrency = DEFAULT_MCP_BATCH_CONCURRENCY,
  processItem,
  onUnexpectedError = defaultUnexpectedError,
  getItemKey = mcpBatchIdempotencyKey,
  keySerializer = null,
  identity = null,
}) {
  const limit = normalizeBatchConcurrency(concurrency);
  const ordered = initializeMessage
    ? [initializeMessage, ...items.filter((item) => item !== initializeMessage)]
    : items;
  const results = new Array(ordered.length);

  function resolveKey(item) {
    if (!getItemKey) return null;
    try {
      return getItemKey(item, identity);
    } catch {
      return null;
    }
  }

  async function runSafe(item, key) {
    try {
      return key != null && keySerializer
        ? await keySerializer(key, () => processItem(item))
        : await processItem(item);
    } catch {
      return onUnexpectedError(item) ?? defaultUnexpectedError(item);
    }
  }

  let startIndex = 0;
  if (initializeMessage && ordered.length > 0) {
    results[0] = await runSafe(ordered[0], null);
    startIndex = 1;
  }

  const remaining = ordered.length - startIndex;
  if (remaining === 1) {
    results[startIndex] = await runSafe(ordered[startIndex], resolveKey(ordered[startIndex]));
  } else if (remaining > 1) {
    const lanes = [];
    const keyedLanes = new Map();
    for (let index = startIndex; index < ordered.length; index += 1) {
      const key = resolveKey(ordered[index]);
      if (key == null) {
        lanes.push({ key: null, indices: [index] });
      } else {
        let lane = keyedLanes.get(key);
        if (!lane) {
          lane = { key, indices: [] };
          keyedLanes.set(key, lane);
          lanes.push(lane);
        }
        lane.indices.push(index);
      }
    }
    const workerCount = Math.min(limit, lanes.length);
    let nextLane = 0;
    const workers = [];
    for (let worker = 0; worker < workerCount; worker += 1) {
      workers.push(
        (async () => {
          while (nextLane < lanes.length) {
            const lane = lanes[nextLane];
            nextLane += 1;
            for (const index of lane.indices) {
              results[index] = await runSafe(ordered[index], lane.key);
            }
          }
        })()
      );
    }
    await Promise.all(workers);
  }

  const replies = [];
  for (const reply of results) {
    if (reply && !reply.notification) replies.push(reply);
  }
  return replies;
}
