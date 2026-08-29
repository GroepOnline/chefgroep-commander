# packages/gateway

Stateless `commander-gateway` MCP facade (CHE-167 / ADR-0006).

ChatGPT, hosted Cursor/Codex, and Kater speak **Streamable HTTP** at `POST /mcp`. Stdio lives in `packages/mcp-compat` for local clients only.

## Bootstrap bind

Loopback only (`127.0.0.1`). Do not expose this process on a public interface. Ingress adapters (ADR-0007) sit in front: optional OpenAI Secure MCP Tunnel, Cloudflare Access/Tunnel as alternative/fallback, or direct Streamable HTTP. None of those replace this package. Tailscale is gateway-to-`commanderd`, not ChatGPT-to-device. Gateway health does not require OpenAI.

Optional OpenAI Secure MCP Tunnel is a separate ingress adapter (`packages/ingress-openai-tunnel`). The gateway does not require `tunnel-client` to start.

## Tools

`machine.run` requires `device_id`. PID-only routing fails closed.

On Linux, an explicit `nativeCommanderdPath` option or `COMMANDER_COMMANDERD_BIN` enables the CHE-203 native execution seam for `machine.run`. The gateway still owns auth/policy/session preparation; `commanderd` owns the actual child PID/process group. A persistent `persistDir` is required for this opt-in path. Without the binary setting, the existing Node supervisor remains the compatibility fallback. With `persistDir`, `machine.task` uses a separate native task ledger plus persistent `commanderd supervise-json`, preserving `run/start/status/cancel` without Node child-process ownership.

## Tests

From repo root: `npm test` (includes `tests/gateway`).
