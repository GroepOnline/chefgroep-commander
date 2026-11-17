#!/usr/bin/env bash
# start-server.sh — run on the VISUAL host (desktop with a GUI session).
# Starts the showcase commander gateway on loopback and waits for /healthz.
set -euo pipefail
cd "$(dirname "$0")"

PORT="${COMMANDER_DEMO_PORT:-8081}"
DEMO_HOME="${COMMANDER_DEMO_HOME:-$HOME/commander-demo}"
LOG="$DEMO_HOME/gateway.log"

command -v node >/dev/null || { echo "node >= 20 required"; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' \
  || { echo "node >= 20 required (found $(node -v))"; exit 1; }

COMMANDERD_BIN="${COMMANDERD_BIN:-$PWD/../../target/release/commanderd}"
if [ ! -x "$COMMANDERD_BIN" ]; then
  echo "commanderd not found at $COMMANDERD_BIN"
  echo "build it:  (cd ../.. && cargo build --release -p commanderd)"
  echo "or set COMMANDERD_BIN=/path/to/commanderd"
  exit 1
fi

mkdir -p "$DEMO_HOME/state" "$DEMO_HOME/screens"
chmod 700 "$DEMO_HOME/state" "$DEMO_HOME/screens"  # screenshot gate requires 0700

if [ -z "${COMMANDER_MCP_TOKEN:-}" ]; then
  COMMANDER_MCP_TOKEN="$(openssl rand -hex 16)"
  echo "$COMMANDER_MCP_TOKEN" > "$DEMO_HOME/token"
  chmod 600 "$DEMO_HOME/token"
  echo "generated token -> $DEMO_HOME/token"
else
  echo "$COMMANDER_MCP_TOKEN" > "$DEMO_HOME/token"
  chmod 600 "$DEMO_HOME/token"
fi

# tailscale ssh must be ON so headless clients can reach this host.
if command -v tailscale >/dev/null; then
  tailscale set --ssh=true 2>/dev/null || true
fi

if curl -sf -m 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then
  echo "gateway already listening on 127.0.0.1:$PORT"
else
  COMMANDER_MCP_TOKEN="$COMMANDER_MCP_TOKEN" COMMANDERD_BIN="$COMMANDERD_BIN" \
    nohup node server.mjs >> "$LOG" 2>&1 &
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
