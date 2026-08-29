# OpenAI Secure MCP Tunnel canary (this package only)

This canary sits **beside** local stdio and direct Streamable HTTP. It does not
replace them. It does not migrate the fleet. It does not touch vendor Desktop
Commander.

## Side-by-side (required first)

1. Start first-party Commander as usual (`chefgroep-commander.service` on loopback `:18791`).
2. Confirm local stdio (`packages/mcp-compat`) and `curl http://127.0.0.1:18791/mcp` initialize + `tools/list` still work.
3. Leave this adapter **disabled**. Commander `/healthz` must stay green even if `tunnel-client` is absent.

## ChatGPT path (second)

1. Install the **exact** pin from `third_party/openai-tunnel-client.lock.json` (v0.0.13, commit `4b5267f823be0b046bb883aacb51603cfde3a0ea`, flavor `tunnel-client-runtime`, linux amd64/arm64). Verify zip sha256. Do not download `latest`.
2. Create a restricted OpenAI API key with **Tunnels: Read** and **Tunnels: Use** only. Store tunnel id and key in `0600` files. Never commit them.
3. Enable one adapter in `COMMANDER_INGRESS_CONFIG` pointing at `http://127.0.0.1:18791/mcp`.
4. Start only this adapter (`packages/ingress-openai-tunnel/src/cli.mjs start` or the optional unit). Bind health on `127.0.0.1`.
5. In ChatGPT Developer Mode, attach the Secure MCP Tunnel connector to that tunnel id.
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
