/**
 * Authless remote MCP handler.
 *
 * `/mcp` routing adapts the public Cloudflare authless demo
 * (MIT, Copyright (c) 2025 Cloudflare, Inc.). See NOTICE.md.
 * Tool implementations and the gateway contract are ChefGroep's.
 */
import {
  LATEST_PROTOCOL_VERSION,
  McpServer,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';
import {
  GATEWAY_CONTRACT,
  SERVER_NAME,
  SERVER_VERSION,
  surfaceHealth,
  surfaceIdentity,
} from './contract.mjs';
import { ChefAuthError, requireExecuteIdentity } from './chef-auth.mjs';
import { LOCAL_ACTION_DISABLED, LocalActionRejection, executeLocalCommand } from './local-action.mjs';

const emptyInput = z.object({}).strict();
const localActionInput = emptyInput;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', '::1', 'localhost']);
export const MCP_MAX_REQUEST_BYTES = 64 * 1024;

// Pendo MCP Agent Analytics is closed beta. This is a fail-closed preflight,
// NOT an analytics exporter. In particular, no third-party request is emitted.
export const PENDO_MCP_ANALYTICS_UNVERIFIED =
  'Pendo MCP analytics is unavailable: SDK v2 / Cloudflare Workers proof is missing';

export function pendoMcpAnalyticsReadiness(env = {}) {
  if (env?.PENDO_MCP_ANALYTICS_ENABLED !== 'true') {
    return { requested: false, ready: false, missing: [], reason: 'disabled' };
  }
  const missing = [];
  if (!env.PENDO_MCP_APPLICATION_ID) missing.push('PENDO_MCP_APPLICATION_ID');
  if (!env.PENDO_MCP_AGENT_ID) missing.push('PENDO_MCP_AGENT_ID');
  if (env.PENDO_MCP_DATA_PROCESSING_APPROVED !== 'true') {
    missing.push('PENDO_MCP_DATA_PROCESSING_APPROVED');
  }
  // Pendo's documented initMcp() adapter targets the v1 MCP class. This
  // Worker uses the stateless @modelcontextprotocol/server v2 factory.
  // A validated, Worker-compatible adapter and isolated wire-level test
  // must land in a separate reviewed change before ready may become true.
  return {
    requested: true,
    ready: false,
    missing,
    reason: 'sdk-v2-worker-compatibility-not-proven',
  };
}


function normalizeHostname(hostname) {
  return hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

function isLoopbackRequest(request) {
  try {
    return LOOPBACK_HOSTNAMES.has(normalizeHostname(new URL(request.url).hostname));
  } catch {
    return false;
  }
}

function isAllowedMcpOrigin(request, requestUrl) {
  const origin = request.headers.get('origin');
  if (origin === null) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    if (parsed.protocol !== requestUrl.protocol) return false;
    if (!LOOPBACK_HOSTNAMES.has(normalizeHostname(parsed.hostname))) return false;
    return parsed.host.toLowerCase() === requestUrl.host.toLowerCase();
  } catch {
    return false;
  }
}

async function boundedRequest(request) {
  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0 || length > MCP_MAX_REQUEST_BYTES) {
      return null;
    }
  }

  if (!request.body) return request;

  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MCP_MAX_REQUEST_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new Request(request, { method: 'POST', body });
}

function textResult(value) {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
  };
}

export const TOOLS = Object.freeze([
  Object.freeze({
    name: 'commander_health',
    description:
      'Report whether this authless remote tools surface is serving. Does not probe commanderd, the loopback gateway, or any device.',
    call: () => textResult(surfaceHealth()),
  }),
  Object.freeze({
    name: 'commander_identity',
    description:
      "Report this Worker's name, version, and MCP protocol identity. This surface is not commander-gateway and does not replace it.",
    call: () =>
      textResult(
        surfaceIdentity({
          latest: LATEST_PROTOCOL_VERSION,
          supported: SUPPORTED_PROTOCOL_VERSIONS,
        })
      ),
  }),
  Object.freeze({
    name: 'gateway_contract',
    description:
      'Report the documented Commander loopback gateway contract (127.0.0.1:18791). Static facts only: no gateway connection, secrets, shell, or filesystem.',
    call: () => textResult(GATEWAY_CONTRACT),
  }),
  Object.freeze({
    name: 'local_action',
    description:
      'Local execution is disabled until Commander policy and audit integration exists. ChefGroep Auth (Authentik OIDC) with commander:read and commander:execute still gates this compatibility endpoint. It does not run programs or proxy requests; there is no authless command path.',
    inputSchema: localActionInput,
    call: async () => ({
      isError: true,
      content: [{ type: 'text', text: LOCAL_ACTION_DISABLED }],
    }),
  }),
]);

export function createCommanderMcpServer() {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema ?? emptyInput,
      },
      async () => tool.call()
    );
  }
  return server;
}

const mcpHandler = createMcpHandler(createCommanderMcpServer);

function jsonRpc(status, payload, extraHeaders = {}) {
  return Response.json(payload, {
    status,
    headers: { 'cache-control': 'no-store', ...extraHeaders },
  });
}

function chefAuthHeaders(error) {
  return error.status === 401 || error.status === 403
    ? { 'www-authenticate': error.challenge || 'Bearer' }
    : {};
}

function chefAuthErrorPayload(error, id = null) {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: error.status === 403 ? -32003 : -32001,
      message: error.message,
    },
  };
}

function localActionFailurePayload(id = null) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      isError: true,
      content: [{ type: 'text', text: 'local_action failed' }],
    },
  };
}

function chefAuthErrorResponse(error, id = null) {
  return jsonRpc(error.status, chefAuthErrorPayload(error, id), chefAuthHeaders(error));
}

async function parseMcpBatchResponses(response) {
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();
  if (!text) return [];
  if (contentType.includes('text/event-stream')) {
    const messages = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('data: ')) continue;
      try {
        const parsed = JSON.parse(line.slice(6));
        if (Array.isArray(parsed)) {
          messages.push(...parsed);
        } else if (parsed && typeof parsed === 'object') {
          messages.push(parsed);
        }
      } catch {
        // Ignore malformed SSE data frames.
      }
    }
    return messages;
  }
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') return [parsed];
  } catch {
    // Ignore non-JSON bodies.
  }
  return [];
}

function hasNonNullId(entry) {
  return Boolean(
    entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      'id' in entry &&
      entry.id !== null &&
      entry.id !== undefined
  );
}

function combineBatchResponses(rpc, otherResponses, error) {
  const byId = new Map();
  const unmatched = [];
  for (const response of otherResponses) {
    if (hasNonNullId(response)) {
      const queue = byId.get(response.id);
      if (queue) {
        queue.push(response);
      } else {
        byId.set(response.id, [response]);
      }
    } else if (response && typeof response === 'object') {
      unmatched.push(response);
    }
  }

  const combined = [];
  for (const entry of rpc) {
    if (isLocalActionCall(entry)) {
      if (hasNonNullId(entry)) {
        combined.push(
          error instanceof ChefAuthError
            ? chefAuthErrorPayload(error, entry.id)
            : localActionFailurePayload(entry.id)
        );
      }
    } else if (hasNonNullId(entry)) {
      const queue = byId.get(entry.id);
      if (queue && queue.length > 0) {
        combined.push(queue.shift());
      }
    }
  }
  for (const queue of byId.values()) {
    combined.push(...queue);
  }
  combined.push(...unmatched);
  return combined;
}

function isLocalActionCall(entry) {
  return Boolean(
    entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      entry.method === 'tools/call' &&
      entry.params?.name === 'local_action'
  );
}

export async function localActionResponse(
  request,
  rpc,
  env,
  { execute = executeLocalCommand } = {}
) {
  const isNotification = !Object.hasOwn(rpc, 'id');
  const id = rpc.id ?? null;
  let result;
  try {
    await requireExecuteIdentity(request.headers.get('authorization'), env);
    result = await execute();
  } catch (error) {
    if (error instanceof LocalActionRejection) {
      if (isNotification) {
        return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } });
      }
      return jsonRpc(200, {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: error.message }],
        },
      });
    }
    if (error instanceof ChefAuthError) {
      if (isNotification) {
        return new Response(null, {
          status: error.status,
          headers: { 'cache-control': 'no-store', ...chefAuthHeaders(error) },
        });
      }
      return chefAuthErrorResponse(error, id);
    }
    if (isNotification) {
      return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } });
    }
    return jsonRpc(200, {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'local_action failed' }],
      },
    });
  }
  if (isNotification) {
    return new Response(null, { status: 202, headers: { 'cache-control': 'no-store' } });
  }
  const formattedResult =
    result && typeof result === 'object' && Array.isArray(result.content)
      ? result
      : textResult(result ?? { ok: true });
  return jsonRpc(200, {
    jsonrpc: '2.0',
    id,
    result: formattedResult,
  });
}

export async function workerFetch(request, env, ctx) {
  const url = new URL(request.url);
  if (!isLoopbackRequest(request)) {
    return new Response('Forbidden', { status: 403 });
  }
  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/healthz')) {
    return Response.json(surfaceHealth(), {
      headers: { 'cache-control': 'no-store' },
    });
  }
  if (url.pathname === '/mcp') {
    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: { allow: 'POST' },
      });
    }
    if (!isAllowedMcpOrigin(request, url)) {
      return new Response('Forbidden', { status: 403 });
    }
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return new Response('Unsupported Media Type', { status: 415 });
    }
    const bounded = await boundedRequest(request);
    if (!bounded) return new Response('Payload Too Large', { status: 413 });
    if (pendoMcpAnalyticsReadiness(env).requested) {
      return new Response(PENDO_MCP_ANALYTICS_UNVERIFIED, {
        status: 503,
        headers: { 'cache-control': 'no-store' },
      });
    }
    const raw = await bounded.text();
    const replay = new Request(bounded, { method: 'POST', body: raw });
    let rpc = null;
    try {
      rpc = JSON.parse(raw);
    } catch {
      rpc = null;
    }
    if (isLocalActionCall(rpc)) {
      return localActionResponse(request, rpc, env);
    }
    if (Array.isArray(rpc)) {
      const hasLocalAction = rpc.some(isLocalActionCall);
      if (hasLocalAction) {
        try {
          await requireExecuteIdentity(request.headers.get('authorization'), env);
        } catch (error) {
          const otherEntries = rpc.filter((entry) => !isLocalActionCall(entry));
          let otherResponses = [];
          if (otherEntries.length > 0) {
            const forwardHeaders = new Headers(bounded.headers);
            forwardHeaders.delete('content-length');
            const forwardRequest = new Request(bounded.url, {
              method: 'POST',
              headers: forwardHeaders,
              body: JSON.stringify(otherEntries),
            });
            try {
              const otherResponse = await mcpHandler(forwardRequest, env, ctx);
              otherResponses = await parseMcpBatchResponses(otherResponse);
            } catch {
              otherResponses = otherEntries.filter(hasNonNullId).map((entry) => ({
                jsonrpc: '2.0',
                id: entry.id,
                error: { code: -32603, message: 'Internal error' },
              }));
            }
          }
          const payload = combineBatchResponses(rpc, otherResponses, error);
          if (payload.length === 0) {
            return new Response(null, {
              status: error instanceof ChefAuthError ? error.status : 202,
              headers: {
                'cache-control': 'no-store',
                ...(error instanceof ChefAuthError ? chefAuthHeaders(error) : {}),
              },
            });
          }
          if (error instanceof ChefAuthError) {
            const hasSuccessfulReply = otherResponses.some(
              (response) => response && typeof response === 'object' && 'result' in response
            );
            return jsonRpc(
              hasSuccessfulReply ? 200 : error.status,
              payload,
              chefAuthHeaders(error)
            );
          }
          return jsonRpc(200, payload);
        }
      }
    }
    return mcpHandler(replay, env, ctx);
  }
  return new Response('Not Found', { status: 404 });
}
