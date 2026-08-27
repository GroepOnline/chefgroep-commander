# packages/gateway

Stateless `commander-gateway` MCP facade (CHE-167 / ADR-0006).

ChatGPT, hosted Cursor/Codex, and Kater speak **Streamable HTTP** at `POST /mcp`. Stdio lives in `packages/mcp-compat` for local clients only.

## Bootstrap bind

Loopback only (`127.0.0.1`). Do not expose this process on a public interface. Ingress adapters (ADR-0007) sit in front: optional OpenAI Secure MCP Tunnel, Cloudflare Access/Tunnel as alternative/fallback, or direct Streamable HTTP. None of those replace this package. Tailscale is gateway-to-`commanderd`, not ChatGPT-to-device. Gateway health does not require OpenAI.

## Tools

`machine.run` requires `device_id`. PID-only routing fails closed.

## Tests

From repo root: `npm test` (includes `tests/gateway`).
