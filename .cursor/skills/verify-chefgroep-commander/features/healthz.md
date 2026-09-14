# Doctor and healthz

Healthz tells a client whether this loopback gateway is native, healthy, and
safe to drive. Cloud doctor checks Node, FTS5, commanderd, and Git filters.

## Sub-features

- `healthz-json` returns `status=healthy` on loopback.
- `healthz-native` reports `runtime.execution_mode=native` on Cloud.
- `doctor-cloud` fails closed if the Cloud runtime drifted.

## How to get to it (user POV)

- Open `http://127.0.0.1:18791/healthz` (shared Cloud terminal).
- Run `npm run doctor:cloud-agent` from the repo root.
- Run the helper `--feature healthz` against a URL or `--isolated`.

## Driving it with drive-mcp

Preconditions:

- Shared proof: gateway already listening on `127.0.0.1:18791`.
- Isolated proof: `target/release/commanderd` executable.

- **Shared health.** Run
  `node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --url http://127.0.0.1:18791/mcp --feature healthz --out artifacts/healthz-shared.json`.
  Exit 0, JSON `status` is `healthy`, `runtime.execution_mode` is `native`.
- **Cloud doctor.** Run `npm run doctor:cloud-agent`. Exit 0, last line
  contains `Cloud Agent doctor passed`.
- **Isolated health.** Run
  `node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --isolated --feature healthz --out artifacts/healthz-isolated.json`.
  Exit 0, `execution_mode` is `native`.
- **Proof.** Keep both JSON files. Confirm they do not contain
  `target/release/commanderd` as a leaked path inside health JSON.

## Gotchas

- `environment.json` must not inline `COMMANDER_MCP_TOKEN`; empty expansion
  writes a zero-byte bearer file (`AUTH_CONFIG_ERROR`).
- Do not export `COMMANDER_*` into the shell that later runs `npm test`.
- A 200 with `execution_mode` other than `native` on Cloud is not a pass.
- With `COMMANDER_MCP_TOKEN` configured, `auth_required` must be true or the
  helper fails. The isolated helper applies the same token to its own gateway.
