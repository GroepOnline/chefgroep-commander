---
name: verify-chefgroep-commander
description: >-
  Drive ChefGroep Commander the way a client does: loopback Streamable HTTP
  gateway, /healthz doctor, JSON-RPC POST /mcp. Use when proving gateway,
  machine.run, MCP initialize, or Cloud doctor behavior — not a web UI.
owner: chefgroep
plane: company-control
domain: agent-runtime
role: verification
invocable-by:
  - user
  - agent
disable-model-invocation: false
last_reviewed: '2026-09-12'
---

# Verify ChefGroep Commander

Primary surface is the **loopback Streamable HTTP gateway**, not a browser.
MCP is a facade over commanderd. Drive JSON-RPC on `POST /mcp` and treat
`structuredContent` as protocol truth.

This skill stays in this repo. Do not copy the helper into the ChefGroep
skills plugin (`chefgroep-arena/PROMOTION.md`).

Read `features/README.md` and pick one mapped feature per proof run.

## Launch

**Shared Cloud instance** (already started by `.cursor/environment.json`):

- URL: `http://127.0.0.1:18791/mcp`
- Health: `http://127.0.0.1:18791/healthz`
- Command that owns it: `bash scripts/cloud-agent-gateway.sh`
- Ready when `/healthz` JSON has `"status":"healthy"` and
  `"runtime.execution_mode":"native"`
- **Never kill this process by name.** Never `pkill` the gateway. Leave it
  running after the proof.

**Isolated instance** (preferred for mutation, including `machine.run`):

```bash
COMMANDER_HOST=127.0.0.1
COMMANDER_PORT=<free-port>
COMMANDER_DEVICE_ID=verify-isolated
COMMANDER_JOBS_DIR=/tmp/commander-verify-$RUN_ID/jobs
COMMANDER_COMMANDERD_BIN=$PWD/target/release/commanderd
COMMANDER_CWD=/tmp/commander-verify-$RUN_ID/cwd
```

Create the cwd and jobs dir first. Start with
`node packages/gateway/src/cli.mjs` from the repo root, or use the helper
`--isolated` flag (ephemeral `createGateway`, port 0). Bind only `127.0.0.1`.

Ready: helper prints `healthUrl` and `execution_mode`. Teardown: helper
`--isolated` closes the gateway in `finally`. For a manual CLI child, kill
**that PID only**.

`.cursor/mcp.json` is IDE SSOT. Cloud Agents do not auto-load it; drive HTTP
yourself. Opt-in bearer: `COMMANDER_MCP_TOKEN` (never commit, never log).
The isolated helper configures the gateway with that same bearer. When a token
is configured, health verification fails unless `auth_required` is true.

## Doctor

Run first whenever anything looks off:

```bash
node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --isolated --feature healthz
npm run doctor:cloud-agent
```

Worth driving only when:

- `/healthz` is HTTP 200, `status` is `healthy`
- `runtime.execution_mode` is `native` on Cloud
- host is loopback (`127.0.0.1`)
- `auth_required` is true whenever `COMMANDER_MCP_TOKEN` is set

Shared instance device id is `dev-cloud-$(hostname)` (often `dev-cloud-cursor`).

## Drive

Harness: JSON-RPC HTTP via `helpers/drive-mcp.mjs` (wraps
`packages/mcp-compat/src/loopback-client.mjs`).

```bash
# read-only against the shared gateway
node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs \
  --url http://127.0.0.1:18791/mcp \
  --feature mcp-initialize \
  --out /tmp/commander-verify/mcp-initialize.json

node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs \
  --url http://127.0.0.1:18791/mcp \
  --feature tools-list \
  --out /tmp/commander-verify/tools-list.json

# mutation: isolated only unless --allow-shared-mutation
node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs \
  --isolated \
  --feature machine-run \
  --out /tmp/commander-verify/machine-run.json
```

Every MCP feature (`mcp-initialize`, `tools-list`, `machine-run`,
`screenshot`) sends the same initialize body:

- `protocolVersion`: `2025-06-18`
- `clientInfo.name`: `verify-chefgroep-commander`

Do not use the canary client name. Expect `serverInfo.name` =
`chefgroep-commander-gateway` and an `mcp-session-id` header. Later calls
reuse that session.

`machine.run` arguments always include `device_id` plus `session_id`
(`verify-isolated-session` or `verify-shared-session`). Shared
`--allow-shared-mutation` is explicit because completed jobs remain in the
shared ledger; use isolated proof when a clean ledger is required. Read
`structuredContent`; do not scrape `content` text for pid/status.

Recipe files live under `features/`. Start from the baseline in
`features/README.md`.

## Evidence

Proof artifacts go to `/opt/cursor/artifacts/` when this is a Cloud Agent
run, otherwise `--out` path.

Capture:

- the exact command (no tokens)
- HTTP status
- `/healthz` JSON (`execution_mode`, `auth_required`, never a binary path)
- initialize `serverInfo`
- `tools/list` names
- for `machine.run`: `structuredContent.status`, `exit_code`, `stdout`,
  `device_id`, `session_id`, `job_id`

Standards:

- Drive the real `/mcp` and `/healthz` paths, not test-only internals.
- Capture the action and the resulting JSON, not only "it returned 200".
- Side effect for `machine.run`: `job_id` present and `exit_code` 0 on the
  isolated gateway. A shared mutation leaves a completed ledger record, so
  isolated proof is preferred.
- Mocks only inside unit tests; this skill talks to a live listen socket.

## Cleanup

Isolated helper: closes the gateway and removes its temp cwd before publishing
proof. A close failure still removes the temp cwd, but fails verification and
does not emit successful evidence.

Manual isolated CLI: `kill <pid>` of the process you started. Do not
`pkill -f gateway` / `pkill -f commanderd`.

Do not delete `--out` proof files. Do not wipe `~/.commander/jobs` for the
shared Cloud gateway.

## Helpers

```bash
node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --help
```

The helper refuses non-loopback URLs, does not print bearer tokens, and
refuses `machine.run` against a shared URL without `--allow-shared-mutation`.
