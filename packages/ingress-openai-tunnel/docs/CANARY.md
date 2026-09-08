# OpenAI Secure MCP Tunnel canary (this package only)

This canary sits **beside** local stdio and direct Streamable HTTP. It does not
replace them. It does not migrate the fleet. It does not touch vendor Desktop
Commander.

## Side-by-side (required first)

1. Start first-party Commander as usual (`chefgroep-commander.service` on loopback `:18791`).
2. Confirm local stdio (`packages/mcp-compat`) and `curl http://127.0.0.1:18791/mcp` initialize + `tools/list` still work.
3. Leave this adapter **disabled**. Commander `/healthz` must stay green even if `tunnel-client` is absent.

## ChatGPT path (second)

1. On an approved fleet host, run `bash deploy/linux/install-openai-ingress.sh --apply`. It verifies the exact v0.0.13 pin, installs the optional unit and config, but does not start any service.
2. Create the tunnel separately with OpenAI Platform **Tunnels: Read + Manage**. Store its id, a **Tunnels: Read + Use** runtime key, and the gateway bearer in the pre-created `0600` secret files. Never commit them.
3. Explicitly enable and start only `chefgroep-commander-ingress-openai.service`. Its config points at `http://127.0.0.1:18791/mcp`; health remains loopback-only.
4. In ChatGPT Web Developer Mode, open Plugins, create an app, choose **Tunnel**, and select or paste that `tunnel_id`. Ensure the tunnel is associated with the target ChatGPT workspace and the app creator has **Tunnels: Read + Use**.
5. The current bearer-wrapped adapter is **No Authentication** in ChatGPT. It is not per-user OAuth; do not configure OAuth until the gateway has an MCP OAuth 2.1 implementation.
6. Prove `initialize`, `tools/list`, and `tools/call` for **explicit** `device_id` A and B. Missing `device_id` must fail closed.

Adapter health is **not** Commander health. Doctor may print `adapter_*` fields; `/healthz` on the gateway stays authoritative for Commander.

## Rollback

Disable or remove **this adapter only**:

```bash
systemctl --user disable --now chefgroep-commander-ingress-openai.service
# or
node packages/ingress-openai-tunnel/src/cli.mjs stop --config "$COMMANDER_INGRESS_CONFIG"
```

Unset `COMMANDER_INGRESS_CONFIG` / delete the adapter entry. Do not restart vendor Desktop Commander. Do not take down `chefgroep-commander.service`. Direct HTTP and stdio remain the rollback path.

Live OpenAI credentials are out of CI. CI proves process construction, pin/checksum, loopback, two-device routing through the existing gateway, and that core starts without this binary.
