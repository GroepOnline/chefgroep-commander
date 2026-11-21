#!/usr/bin/env bash
# start-server.sh — run on the VISUAL host (desktop with a GUI session).
# Starts the showcase commander gateway on loopback and waits for /healthz.
set -euo pipefail
cd "$(dirname "$0")" || exit 1

PORT="${COMMANDER_DEMO_PORT:-8081}"
DEMO_HOME="${COMMANDER_DEMO_HOME:-$HOME/commander-demo}"
LOG="$DEMO_HOME/gateway.log"

# The gateway imports node:sqlite — the repo baseline is Node >=22.22.1.
command -v node >/dev/null || { echo "node >= 22.22.1 required"; exit 1; }
node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&(b>22||(b===22&&c>=1)))?0:1)' \
  || { echo "node >= 22.22.1 required (found $(node -v)); the gateway needs node:sqlite"; exit 1; }
command -v curl >/dev/null || { echo "curl required (healthz probe)"; exit 1; }

COMMANDERD_BIN="${COMMANDERD_BIN:-$PWD/../../target/release/commanderd}"
if [ ! -x "$COMMANDERD_BIN" ]; then
  echo "commanderd not found at $COMMANDERD_BIN"
  echo "build it:  (cd ../.. && cargo build --release -p commanderd)"
  echo "or set COMMANDERD_BIN=/path/to/commanderd"
  exit 1
fi

mkdir -p "$DEMO_HOME/state" "$DEMO_HOME/screens"
chmod 700 "$DEMO_HOME/state" "$DEMO_HOME/screens"  # screenshot gate requires 0700

TOKEN_FILE="$DEMO_HOME/token"
if [ -z "${COMMANDER_MCP_TOKEN:-}" ]; then
  # Reuse the saved token: a gateway already running keeps its original
  # bearerToken in memory, so rotating the file would strand clients.
  if [ -s "$TOKEN_FILE" ]; then
    COMMANDER_MCP_TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"
    echo "reusing token from $TOKEN_FILE"
  else
    command -v openssl >/dev/null \
      || { echo "openssl required to generate a token (or export COMMANDER_MCP_TOKEN)"; exit 1; }
    COMMANDER_MCP_TOKEN="$(openssl rand -hex 16)"
    echo "generated token -> $TOKEN_FILE"
  fi
fi
# Write owner-only from creation — no window where the bearer is world-readable.
( umask 077; printf '%s\n' "$COMMANDER_MCP_TOKEN" > "$TOKEN_FILE" )
chmod 600 "$TOKEN_FILE"

# tailscale ssh must be ON so headless clients can reach this host — without
# it the tunnel cannot connect, so fail here instead of reporting "server up".
command -v tailscale >/dev/null \
  || { echo "tailscale required on the server (clients reach it via tailnet ssh)"; exit 1; }
tailscale set --ssh=true || { echo "failed to enable tailscale ssh"; exit 1; }

if curl -sf -m 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
  echo "gateway already listening on 127.0.0.1:$PORT"
else
  # Absolute path keeps the cmdline unique enough to identify in cleanup.
  COMMANDER_MCP_TOKEN="$COMMANDER_MCP_TOKEN" COMMANDERD_BIN="$COMMANDERD_BIN" \
    nohup node "$PWD/server.mjs" >> "$LOG" 2>&1 &
  echo "$!" > "$DEMO_HOME/gateway.pid"
  echo "gateway pid $! — log: $LOG"
fi

for _ in $(seq 1 30); do
  curl -sf -m 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && break
  sleep 1
done
curl -sf -m 2 "http://127.0.0.1:$PORT/healthz" >/dev/null \
  || { echo "gateway failed to come up; see $LOG"; exit 1; }

cat <<EOF

server up:
  device_id : $(curl -s "http://127.0.0.1:$PORT/healthz" | python3 -c 'import json,sys;print(json.load(sys.stdin)["device_id"])' 2>/dev/null || echo '?')
  listen    : 127.0.0.1:$PORT (loopback only — ADR-0006)
  token     : $DEMO_HOME/token

next (on the headless client, e.g. bc-scan-2):
  ./start-tunnel.sh $(tailscale status --json 2>/dev/null | python3 -c 'import json,sys;print(json.load(sys.stdin)["Self"]["HostName"])' 2>/dev/null || echo '<this-host-tailscale-name>')
EOF
