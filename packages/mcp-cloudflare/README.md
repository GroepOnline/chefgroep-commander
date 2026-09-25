# @chefgroep/commander-mcp-cloudflare

Loopback-only Cloudflare Worker that speaks MCP at `/mcp`. Contract tools report Commander
operator facts that are already public in this repository:

- `commander_health` — this Worker is up
- `commander_identity` — name, version, and MCP protocol versions
- `gateway_contract` — documented loopback gateway bind (`127.0.0.1:18791`)
- `local_action` — one local command, its exit code, and its output

Contract tools are authless. `local_action` runs only after ChefGroep Auth
(Authentik OIDC) admits the caller with `commander:read` and `commander:execute`.
There is no authless command path. It runs only in this local Worker process.
It is not a public device daemon.

Configure the same resource-server variables as the gateway
(`COMMANDER_OAUTH_RESOURCE`, `COMMANDER_OAUTH_AUTHORIZATION_SERVER`,
`COMMANDER_OAUTH_PLANE`, and either `COMMANDER_OAUTH_JWKS_URL` or the
introspection pair). The loopback executor reads
`COMMANDER_OAUTH_SERVICE_TOKEN_FILE` in this process. Put Worker bindings in
gitignored `.dev.vars`. Do not pass service tokens on the command line.

It rejects non-loopback request URLs, does not replace `commander-gateway`, does
not proxy shell, filesystem, or device execution, and does not read service
secrets into command output. The Wrangler configuration disables `workers.dev`; do not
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
