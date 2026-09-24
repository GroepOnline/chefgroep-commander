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

const emptyInput = z.object({}).strict();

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
        inputSchema: emptyInput,
      },
      async () => tool.call()
    );
  }
  return server;
}

const mcpHandler = createMcpHandler(createCommanderMcpServer);

export function workerFetch(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/healthz')) {
    return Response.json(surfaceHealth(), {
      headers: { 'cache-control': 'no-store' },
    });
  }
  if (url.pathname === '/mcp') {
    return mcpHandler(request, env, ctx);
  }
  return new Response('Not Found', { status: 404 });
}
