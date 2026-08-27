# packages/gateway

Stateless `commander-gateway` MCP facade (CHE-167 / ADR-0006).

ChatGPT, hosted Cursor/Codex, and Kater speak **Streamable HTTP** at `POST /mcp`. Stdio lives in `packages/mcp-compat` for local clients only.

## Bootstrap bind

Loopback only (`127.0.0.1`). Do not expose this process on a public interface. Cloudflare Access/Tunnel is the later ChatGPT edge. Tailscale is gateway-to-`commanderd`, not ChatGPT-to-device.

Optional OpenAI Secure MCP Tunnel is a separate ingress adapter (`packages/ingress-openai-tunnel`). The gateway does not require `tunnel-client` to start.

## Tools

`machine.run` requires `device_id`. PID-only routing fails closed.

## Tests

From repo root: `npm test` (includes `tests/gateway`).
