# @chefgroep/commander-mcp-cloudflare

Loopback-only Cloudflare Worker that speaks MCP at `/mcp`. Contract tools report Commander
operator facts that are already public in this repository:

- `commander_health` — this Worker is up
- `commander_identity` — name, version, and MCP protocol versions
- `gateway_contract` — documented loopback gateway bind (`127.0.0.1:18791`)
- `local_action` — disabled compatibility endpoint; no execution

Contract tools are authless. `local_action` preserves fail-closed ChefGroep Auth
(Authentik OIDC), requiring both `commander:read` and `commander:execute`, then
returns a fixed disabled error. Its input schema accepts no command or action.
Crafted requests cannot bypass the disabled state. It never starts a process,
reads command output, or forwards to a loopback executor.

Execution can return only through a separately reviewed typed action contract
using central Commander policy, bounded supervision and audit. OAuth alone is
not that boundary. The old free-command executor and port 8789 launcher are removed.

The existing gateway resource-server variables configure authentication:
`COMMANDER_OAUTH_RESOURCE`, `COMMANDER_OAUTH_AUTHORIZATION_SERVER`,
`COMMANDER_OAUTH_PLANE`, and either `COMMANDER_OAUTH_JWKS_URL` or the introspection
pair. Configuration never enables execution. Do not copy production secrets into
local dev bindings; fixtures use generated keys and fake service tokens.

The Worker rejects non-loopback request URLs, does not replace `commander-gateway`,
and does not proxy shell, filesystem or device execution. The Wrangler
configuration disables `workers.dev`; do not
`wrangler deploy` it. `npm run deploy` exits 1. Local loopback proof is `npm start`
(`http://127.0.0.1:8788/mcp`).

The `/mcp` handler follows the public authless Workers demo. See `NOTICE.md`.
Cloudflare Workers observability is left off.

```bash
cd packages/mcp-cloudflare
npm install
npm test
npm start
```

From the repository root, with the Worker already listening:

```bash
node scripts/prove-mcp-cloudflare.mjs
```


## Pendo MCP analytics preflight (inactive)

This Cloudflare Worker uses stateless MCP SDK **v2** and stays loopback-only. Pendo
MCP Agent Analytics is closed beta, and its documented TypeScript adapter is
written for the older v1 \`@modelcontextprotocol/sdk\` class. It has **not**
been shown to work on the Worker runtime. No Pendo dependency, tokens, exporter
or outbound analytics are installed or executed.

See [the Pendo MCP compatibility contract](../../docs/observability/pendo-mcp-analytics-compatibility.md).
\`PENDO_MCP_ANALYTICS_ENABLED\` is **not** an activation switch: attempting to
set it to \`true\` fails closed with HTTP 503 on ordinary MCP requests, rather
than falsely showing successful telemetry. Existing \`local_action\` authorization,
loopback policy, health endpoint and normal requests when the switch is unset
remain unchanged. The preflight does not print or retain Application IDs or credentials.
