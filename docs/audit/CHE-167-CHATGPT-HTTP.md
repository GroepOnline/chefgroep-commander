# CHE-167 ChatGPT Streamable HTTP (loopback contract)

Issue: [CHE-167](https://linear.app/chefgroepp/issue/CHE-167/commander-m2-stateless-gateway-with-tailscale-device-routing-and)
ADR: `docs/adr/ADR-0006-chatgpt-streamable-http-mcp.md`

This slice is the **ChatGPT transport contract**, not the full M2 remote mesh.

## Landed

- `packages/gateway` Streamable HTTP MCP at `POST /mcp` (`initialize`, `tools/list`, `tools/call`).
- ChatGPT CORS origin `https://chatgpt.com`.
- `machine.run` requires `device_id`; PID-only routing fails closed.
- Child env allowlist (no service-token inheritance).
- Bind refused unless loopback.

## Not this PR

- Cloudflare Access/Tunnel public edge
- OpenAI Secure MCP Tunnel ingress (ADR-0007, pin-only follow-up)
- Tailscale gateway-to-device
- OAuth Dynamic Client Registration
- Durable `commanderd` PTY (CHE-164)
- Replacing live Desktop Commander / `mcp.desktopcommander.app`

## Verify

`npm test` from repo root. Gateway tests: `tests/gateway/streamable-http.test.mjs`.
