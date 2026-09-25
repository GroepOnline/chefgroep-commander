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
import { LocalActionRejection, executeLocalCommand, formatLocalAction } from './local-action.mjs';

const emptyInput = z.object({}).strict();
const localActionInput = z
  .object({
    command: z.string().max(200),
  })
  .strict();
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);
export const MCP_MAX_REQUEST_BYTES = 64 * 1024;

function isLoopbackRequest(request) {
  try {
    return LOOPBACK_HOSTNAMES.has(new URL(request.url).hostname);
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
      'Run one command in this local Worker dev process and return its exit code and output. Requires ChefGroep Auth (Authentik OIDC) with commander:execute. Not a public device daemon and not a proxy in front of commander-gateway or commanderd. There is no authless command path.',
    inputSchema: localActionInput,
    call: async () => ({
      isError: true,
      content: [{ type: 'text', text: 'rejected: ChefGroep Auth required' }],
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

function jsonRpc(status, payload) {
  return Response.json(payload, {
    status,
    headers: { 'cache-control': 'no-store' },
  });
}

async function localActionResponse(request, rpc, env) {
  const id = rpc.id ?? null;
  try {
    const identity = await requireExecuteIdentity(request.headers.get('authorization'), env);
    const result = await executeLocalCommand(rpc.params?.arguments?.command, {
      identity,
      authorization: request.headers.get('authorization'),
    });
    return jsonRpc(200, {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: formatLocalAction(result) }],
      },
    });
  } catch (error) {
    if (error instanceof LocalActionRejection) {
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
      return jsonRpc(error.status, {
        jsonrpc: '2.0',
        id,
        error: {
          code: error.status === 403 ? -32003 : -32001,
          message: error.message,
        },
      });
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
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return new Response('Unsupported Media Type', { status: 415 });
    }
    const bounded = await boundedRequest(request);
    if (!bounded) return new Response('Payload Too Large', { status: 413 });
    const raw = await bounded.text();
    const replay = new Request(bounded, { method: 'POST', body: raw });
    let rpc = null;
    try {
      rpc = JSON.parse(raw);
    } catch {
      rpc = null;
    }
    if (rpc && rpc.method === 'tools/call' && rpc.params?.name === 'local_action') {
      return localActionResponse(request, rpc, env);
    }
    return mcpHandler(replay, env, ctx);
  }
  return new Response('Not Found', { status: 404 });
}
