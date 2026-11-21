# Commander showcase — headless client drives a visual desktop

One-command reproduction of the recorded demo: a **headless client**
(bc-scan-2, a GCP box, opencode/devin CLI) drives a **visual desktop host**
(a laptop or workstation with a GUI session) through ChefGroep Commander.

```text
 HEADLESS CLIENT                     VISUAL DESKTOP HOST
 (bc-scan-2 / opencode)              (laptop joep / any GUI box)
 ┌──────────────────┐                ┌────────────────────────────┐
 │ opencode / devin │                │ gateway  127.0.0.1:8081    │
 │ run-demo.mjs     │── ssh -L ─────▶│ commanderd (native)        │
 │                  │  via tailscale │  • mkdir / files on screen │
 │ 127.0.0.1:18080  │   nc %h %p     │  • browser, file manager   │
 └──────────────────┘                │  • screenshot              │
                                    └────────────────────────────┘
```

## Prerequisites

| side              | needs                                                                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| server (desktop)  | node ≥ 22.22.1 (the gateway imports `node:sqlite`), `curl`, `python3`, `openssl` (token generation), `commanderd` binary (`cargo build --release -p commanderd` or `COMMANDERD_BIN=`), tailscale joined with `--ssh` (the script enables it), a logged-in GUI session on `:0` |
| client (headless) | tailscale joined (any tag), `ssh`, `curl`, `python3`, node ≥ 20 for `run-demo.mjs`                                                                                                           |

## Run it

```bash
# 1 — on the DESKTOP host
./demo/showcase/start-server.sh            # prints device_id, writes ~/commander-demo/token

# 2 — on the HEADLESS client
./demo/showcase/start-tunnel.sh <server-tailscale-name>   # forwards 127.0.0.1:18080 → server:8081

# 3 — on the client, scripted full walk (all 8 tools)
COMMANDER_MCP_TOKEN=<token-from-step-1> node demo/showcase/run-demo.mjs
#     writes demo/showcase/evidence/<ts>/ with every JSON result, the screenshot and SUMMARY.md
```

Or let an agent drive it — merge `opencode.mcp.json` into opencode's config
and paste the prompt from `PROMPT.md`; `devin mcp add` snippet included there.

## What the demo proves

| step  | tool                        | proves                                                                       |
| ----- | --------------------------- | ---------------------------------------------------------------------------- |
| 1     | MCP initialize + tools/list | gateway MCP transport, session handshake, 8-tool surface                     |
| 2     | machine.devices             | device registry / routing                                                    |
| 3–6   | machine.run                 | v2 exec path (`executable`+`argv`, stdin, env_overlay)                       |
| 7–8   | machine.run × GUI           | visual actions: file manager + browser on the remote screen (detached via `setsid --fork`) |
| 9     | machine.screenshot          | screen capture returned to the client                                        |
| 10–12 | machine.workspace           | identify/claim/read on a repo root, then release the claim lease             |
| 13–14 | machine.lease               | acquire/release on a real job_id                                             |
| 15    | machine.service             | systemd user-unit status (policy-scoped)                                     |
| 16–17 | machine.task                | agent task run — only when cursor/codex/cline is installed, else honest skip |
| 18    | machine.job                 | audit ledger                                                                 |

Every result lands in `evidence/<ts>/`; an honest `skipped:` is not a failure,
a real error exits non-zero.

## Errors hit while recording, and how this package avoids them

| error (seen in the video run)                 | cause                                            | encoded fix                                                                                                |
| --------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `tailscale ssh -L` fails                      | `tailscale ssh` has no `-L` flag                 | `start-tunnel.sh` uses system ssh + `ProxyCommand tailscale nc` — same tailnet-SSH auth, real `-L` forward |
| "Failed to connect" in the MCP client         | the forward tunnel dropped mid-run               | `ExitOnForwardFailure` + `ServerAlive*` keepalive + healthz probe before printing the endpoint             |
| gateway refused a `0.0.0.0` bind              | ADR-0006: loopback-only                          | server binds `127.0.0.1`; reachability is always via the tunnel, never by rebinding                        |
| `tailscale ssh` refused (chef-free-gcp-01)    | `sshEnabled` was off on the host                 | `start-server.sh` runs `tailscale set --ssh=true`; tunnel script also verifies the peer is visible first   |
| `machine.service` → POLICY_DENIED             | `Policy.trusted` does not grant `system.service` | `server.mjs` adds `system.service:status:*` (read-only; start/stop stay denied)                            |
| `machine.run` `command:` → POLICY_DENIED      | legacy shell path needs `process.shell`          | demo uses the v2 `executable`+`argv` contract everywhere                                                   |
| `machine.service` "invalid systemd unit name" | param is `unit`, not `service`                   | `run-demo.mjs` passes `unit` (+ falls back across real units)                                              |
| `machine.lease` → UNKNOWN_JOB                 | lease needs an existing resource_id              | demo acquires on the job_id that step 5 actually created                                                   |
| `machine.task` failed, os error 2             | agent_type needs cursor/codex/cline on the host  | demo probes with `which` first and reports an honest skip                                                  |

## Cleanup

```bash
# client
pkill -f "ssh.*-L.*18080:127.0.0.1:8081"
# server — the launcher records the pid it started in gateway.pid; only kill
# it when that pid still belongs to the gateway (pids get recycled)
pid="$(cat ~/commander-demo/gateway.pid 2>/dev/null)"
if [ -n "$pid" ] && grep -aq 'demo/showcase/server\.mjs' "/proc/$pid/cmdline" 2>/dev/null; then
  kill "$pid"
else
  pkill -f 'demo/showcase/server\.mjs'
fi
rm -rf ~/commander-demo
```

Reference recordings (made on chef-free-gcp-01 ↔ this VM, 2026-11-16/17) are
linked from the PR that added this demo.
