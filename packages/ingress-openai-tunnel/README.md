# packages/ingress-openai-tunnel

Optional **OpenAI Secure MCP Tunnel** ingress adapter. It is not Commander core.

```text
ChatGPT / Codex
  -> OpenAI Secure MCP Tunnel
  -> tunnel-client (this package)
  -> loopback Streamable HTTP /mcp
  -> commander-gateway (auth, principal, policy, routing)
  -> Tailscale
  -> commanderd
```

Removing this package, or leaving it disabled, leaves Commander operational.
Local stdio and direct loopback HTTP keep working. An OpenAI outage degrades
only this adapter.

## What this is not

- Not a second MCP server or tool catalog. `packages/gateway` remains authoritative.
- Not Tailscale. Tailscale stays gateway-to-device. Do not run this tunnel on every fleet host.
- Not execution authority. The adapter transports calls; it does not run OS commands.
- Not a replacement for Commander identity. Tunnel/client identity is translated to a Commander principal at the edge (`ingress:<adapter_id>`, kind `chatgpt`). OpenAI ids never enter protocol types.

## Pin

Exact `openai/tunnel-client` **v0.0.13** (`4b5267f823be0b046bb883aacb51603cfde3a0ea`) in
`third_party/openai-tunnel-client.lock.json`. Never download `latest`.
Verify sha256 before extract. Fleet arches: Linux amd64/arm64 (fail closed on Darwin/Windows
and on checksum/version mismatch).

Preferred binary flavor: `tunnel-client-runtime` (`run` only, no admin-key CLI).
Do not pin the full client or `tunnel-client-runtime-cloudflared` as the fleet artifact.
If a full client is already installed locally, `runtimes connect/status/stop` may be used as
the managed supervisor. Do not use `nohup`/`disown`.

## Config

Generic ingress JSON (not a global OpenAI switch):

```json
{
  "adapters": [
    {
      "id": "chatgpt-secure-mcp",
      "type": "openai-secure-mcp-tunnel",
      "enabled": true,
      "mcp_url": "http://127.0.0.1:18791/mcp",
      "binary_path": "/home/joep/.local/share/chefgroep-commander/libexec/tunnel-client-runtime",
      "binary_sha256": "<sha256 of the extracted binary>",
      "health_listen_addr": "127.0.0.1:18792",
      "supervision": "auto",
      "secrets": {
        "tunnel_id_file": "/home/joep/.config/chefgroep-commander/secrets/openai-tunnel-id",
        "api_key_file": "/home/joep/.config/chefgroep-commander/secrets/openai-tunnel-api-key"
      }
    }
  ]
}
```

Point `COMMANDER_INGRESS_CONFIG` at that file. Secrets are file-backed: tunnel id plus a **restricted** runtime API key (`Tunnels: Read` + `Tunnels: Use` only). No admin key in the long-running adapter. Keys are passed as `file:` references, not argv.

Loopback only. `0.0.0.0` is refused.

## Run

```bash
node packages/ingress-openai-tunnel/src/cli.mjs start --config /path/to/ingress.json
node packages/ingress-openai-tunnel/src/cli.mjs status
node packages/ingress-openai-tunnel/src/cli.mjs stop
```

Gateway CLI does not start this adapter and does not require `tunnel-client`.

Canary and rollback: [`docs/CANARY.md`](docs/CANARY.md).
