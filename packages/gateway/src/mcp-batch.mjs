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
 * Executes an MCP JSON-RPC batch with `initializeMessage` awaited strictly
 * before any sibling starts, then dispatches remaining items through a
 * bounded-concurrency worker pool while preserving deterministic reply order.
 */
export async function executeMcpBatch({
  items,
  initializeMessage = null,
  concurrency = DEFAULT_MCP_BATCH_CONCURRENCY,
  processItem,
  onUnexpectedError = defaultUnexpectedError,
}) {
  const limit = normalizeBatchConcurrency(concurrency);
  const ordered = initializeMessage
    ? [initializeMessage, ...items.filter((item) => item !== initializeMessage)]
    : items;
  const results = new Array(ordered.length);

  async function runSafe(item) {
    try {
      return await processItem(item);
    } catch {
      return onUnexpectedError(item);
    }
  }

  let startIndex = 0;
  if (initializeMessage && ordered.length > 0) {
    results[0] = await runSafe(ordered[0]);
    startIndex = 1;
  }

  const remaining = ordered.length - startIndex;
  if (remaining === 1) {
    results[startIndex] = await runSafe(ordered[startIndex]);
  } else if (remaining > 1) {
    const workerCount = Math.min(limit, remaining);
    let nextIndex = startIndex;
    const workers = [];
    for (let worker = 0; worker < workerCount; worker += 1) {
      workers.push(
        (async () => {
          while (nextIndex < ordered.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await runSafe(ordered[index]);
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
