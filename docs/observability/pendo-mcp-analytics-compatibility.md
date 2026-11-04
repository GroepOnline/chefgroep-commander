# Pendo MCP Agent Analytics – Cloudflare v2 compatibility gate

**Status: SOURCE-ONLY / NOT INSTRUMENTED / NO EGRESS.**
Owner: ChefGroep Engineering. Reviewed 2026-10-25. Intended target:
\`packages/mcp-cloudflare/src/server.mjs\`, the loopback-only MCP Worker.

## Reality, not assumptions

- The target is JavaScript using Cloudflare Agents \`createMcpHandler\` with
  stateless \`@modelcontextprotocol/server@2.3.1\`, not the older
  \`@modelcontextprotocol/sdk\` McpServer class. The factory creates a separate
  MCP server for each request and must not be replaced with one global instance.
- Pendo's \`setup-mcp-agent-analytics\` skill describes \`initMcp()\` and
  \`pendo-server-sdk\`, with v1 MCP classes; Pendo says MCP Analytics is **closed
  beta**. No proof exists that this SDK supports v2 or Cloudflare Workers.
- This is not the Pendo MCP server that *reads* a Pendo subscription; Agent
  Analytics would *export* ChefGroep MCP usage to Pendo.
- No active Pendo connection, Application/Public App ID, Agent ID, region or
  data-processing approval was established. None are present in this PR.

## Security and execution contract

- No output, arguments, authorization header, user intent, bearer token,
  customer identifier, or secrets may be exported without scoped approval and
  negative wire-level tests. Pendo's \`redact:true\` is not by itself proof.
- MCP-only instrumentation: never call general \`pendo.init()\`, patch unrelated
  LLM clients, or create a second user-facing MCP or scheduler.
- Keep \`local_action\` out of any authless telemetry path. Its existing
  ChefGroep Auth denial and execute-disabled gate must not change.
- Keep the Workers service loopback-only; \`workers_dev:false\`,
  \`preview_urls:false\`, \`npm run deploy\` still refuses deployment.
- \`PENDO_MCP_ANALYTICS_ENABLED=true\` blocks ordinary MCP calls with 503 until a
  separate reviewed implementation proves compatibility. It never claims
  active analytics based on the presence of environment variables.

## Required evidence before an implementation PR

1. Get the real Pendo App ID (the Public App ID) and Agent ID by an authorized
   owner; identify region and explicitly approve data-processing scope. Store
   configuration in approved secrets/bindings, never in Git or test snapshots.
2. Establish Pendo MCP Agent Analytics beta access for this subscription.
3. In an isolated test runner, pin and inspect the Pendo npm SDK and prove
   \`initMcp()\` accepts \`@modelcontextprotocol/server\` **v2** McpServer while
   Cloudflare \`createMcpHandler\` creates per-request instances; prove Worker
   build compatibility. Do not silently downgrade MCP or add legacy state.
4. Drive real JSON-RPC \`initialize\`, \`tools/list\` and \`tools/call\` through a
   local test client to a *local capture sink*. Assert only allowlisted,
   redacted MCP events, no auth data, no remote egress on negative paths,
   clean session grouping and no traffic from general agents.
5. Only then add pinned SDK, matching package-lock, feature-gated wiring,
   rollback and exact-head CI tests. After controlled staging activation,
   verify Pendo receives trace events **and** Pendo UI shows them. A transport
   200 alone is not an acceptance result.

## Verification available in this PR

\`node --test tests/ingress/pendo-mcp-analytics.test.mjs\` covers disabled
behavior, missing IDs, 503 fail-closed behavior, non-reflection of env
credential values and inbound bearer headers in responses, loopback rejection
and unchanged \`local_action\`/health. It does not claim
SDK-level or Pendo end-to-end acceptance.

References: Pendo \`setup-mcp-agent-analytics\` skill, Pendo AI Skills
documentation and Cloudflare stateless MCP handler API documentation.
This evidence is deliberately separate from ChefGroep Auth A4/A5/A6 and does
not authorize Auth 0.2.0 promotion. UDO excluded.
