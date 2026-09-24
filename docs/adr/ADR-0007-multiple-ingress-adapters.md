# ADR-0007: Multiple ingress adapters; OpenAI Secure MCP Tunnel is optional

Status: Accepted
Date: 2026-08-27
Supersedes: the public-edge *path* statements in [ADR-0006](ADR-0006-chatgpt-streamable-http-mcp.md) (items 2, 4, 5). ADR-0006 remains the Streamable HTTP MCP contract.
Related: CHE-167, CHE-195, ADR-0001, ADR-0002

## Context

ADR-0006 made Streamable HTTP MCP on `commander-gateway` the ChatGPT/Cursor/Codex/Kater remote contract, and named Cloudflare Access/Tunnel as the later public URL. That is still a valid path. It is no longer the only allowed ingress.

OpenAI now ships [Secure MCP Tunnel](https://github.com/openai/tunnel-client): a customer-run agent that long-polls `api.openai.com` over outbound HTTPS and forwards work to a private Streamable HTTP or stdio MCP server. ChatGPT Developer Mode can attach that tunnel instead of a public `https://…/mcp` URL. ChefGroep already uses a similar pattern for Brain MCP.

A Windows-oriented product ([chat-on-steroids](https://github.com/totec448-spec/chat-on-steroids)) also wraps `tunnel-client`. It is a research source for pin/checksum, setup-state, reconnect, health and packaging patterns only.

Risks to reject:

- treating OpenAI as Commander core or a ChatGPT rewrite;
- replacing `commander-gateway` with `tunnel-client`;
- opening a public inbound port on `commanderd`;
- making OpenAI required for Commander health;
- mixing Cloudflare's companion into the OpenAI adapter.

## Decision

Commander stays **provider-neutral**. Ingress is a set of optional adapters in front of the same loopback Streamable HTTP gateway.

```text
ChatGPT / Cursor / Codex / Kater / CI
        |            |              |
 OpenAI Secure    Cloudflare     Direct Streamable HTTP
 MCP Tunnel       Access/Tunnel  (private / loopback)
 (optional)       (optional /    or stdio (laptop)
                   fallback)
        \            |              /
         \           |             /
          commander-gateway  (stateless MCP facade)
                    |
            Tailscale / private fleet
                    |
               commanderd
```

1. **OpenAI Secure MCP Tunnel** is one optional OpenAI-specific private ingress adapter. It is outbound-only from the ChefGroep side. ChatGPT talks to OpenAI's hosted `/v1/mcp/{tunnel_id}`; `tunnel-client` polls OpenAI and forwards to `commander-gateway` on loopback. Pin is `third_party/openai-tunnel-client.lock.json` (exact tag `v0.0.13`, never `latest`).
2. **Cloudflare Access/Tunnel** remains an alternative/fallback public-edge adapter. It is not bundled inside the OpenAI adapter. Do not use `tunnel-client-runtime-cloudflared` as the Commander OpenAI pin.
3. **Direct Streamable HTTP** to `commander-gateway` remains valid (private network, loopback tests, future authenticated edge).
4. **stdio** remains a local laptop adapter (`packages/mcp-compat`) only.
5. **Future adapters are allowed** if they terminate on the same gateway MCP contract and do not give `commanderd` a public inbound port.
6. **Tailscale stays gateway-to-device / private fleet.** It is not ChatGPT-to-device and not an OpenAI replacement.
7. **`commanderd` gets no public inbound port from this feature** and has **no OpenAI dependency**. Disabling the OpenAI adapter must not take down gateway or daemon health.

This is not a ChatGPT rewrite, not a new core, not a replacement for `commander-gateway`, Tailscale, or the MCP catalog.

## Consequences

- Runtime supervision of `tunnel-client` belongs in a later `packages/ingress-*` lane. This ADR + lockfile + docs do not add that process.
- Enabling the OpenAI adapter adds explicit outbound HTTPS to `api.openai.com:443` (`/v1/tunnels/*`). MCP payloads then traverse OpenAI. That is documented, optional, and not unexpected-vendor-telemetry.
- `CONTROL_PLANE_API_KEY` and `CONTROL_PLANE_TUNNEL_ID` stay in the adapter's secret files. They are not copied into `commanderd` child environments.
- Canary/rollback for this adapter is independent of the first-party Commander unit and of vendor Desktop Commander (see `docs/CANARY.md`).
- ADR-0006's "ChatGPT connector URL is `https://<cloudflare-edge>/mcp` later" is now one of several connector configurations, not the only one.

## Addendum (2026-09-24)

Clients configure their own MCP URL. A public hostname such as a Cloudflare ingress may exist for deployment, but it is not the only client setup, and docs do not treat one `*.chefgroep.online` URL as the way to connect.

A public connect uses ChefGroep Auth OAuth. The authorization server advertised to the client is `COMMANDER_OAUTH_AUTHORIZATION_SERVER`. If that variable is unset, the gateway does not invent an issuer.

`COMMANDER_FLEET_HOST` is the tailnet address the gateway listens on beside loopback. When it is empty, the listener stays on loopback.

## Amendment (2026-09-24): tailnet is transport, not identity

A listen address does not authenticate the caller. Tailscale remains the private path between the gateway and devices. It is not a client identity, and a source address in `100.64.0.0/10` or `fd7a:115c:a1e0::/48` does not authorize `/mcp`.

Loopback behavior is unchanged: a bearer token stays opt-in through `COMMANDER_BEARER_TOKEN_FILE` (or the `COMMANDER_MCP_TOKEN` launcher that writes that file). Any non-loopback listener, including the tailnet fleet host, fails closed at startup unless authentication is configured. Configured means a non-empty bearer token, or `COMMANDER_OAUTH_AUTHORIZATION_SERVER` set to the client-configured ChefGroep Auth issuer. A zero-byte or whitespace-only token file is not configured. The process prints the refusal, exits non-zero, and does not bind. Public wildcards (`0.0.0.0`, `::`) stay refused even when authentication is configured.

While a non-loopback listener is configured, every `/mcp` method requires authentication. A missing or wrong credential returns 401 with `WWW-Authenticate`. No session is created and no tool runs. `/healthz` may stay unauthenticated and must not return tokens or the issuer. The earlier sentence that fleet callers skip authentication is withdrawn.
