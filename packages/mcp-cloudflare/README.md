# @chefgroep/commander-mcp-cloudflare

Authless, loopback-only Cloudflare Worker that speaks MCP at `/mcp`. It reports Commander
operator facts that are already public in this repository:

- `commander_health` — this Worker is up
- `commander_identity` — name, version, and MCP protocol versions
- `gateway_contract` — documented loopback gateway bind (`127.0.0.1:18791`)
- `local_action` — one local command, its exit code, and its output

`local_action` runs only in this local Worker process.
It is not a public device daemon.

It rejects non-loopback request URLs, does not replace `commander-gateway`, does
not proxy device execution through commanderd, and does not read service
secrets. The Wrangler configuration disables `workers.dev`; do not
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
