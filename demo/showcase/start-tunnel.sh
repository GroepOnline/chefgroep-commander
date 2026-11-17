#!/usr/bin/env bash
# start-tunnel.sh — run on the HEADLESS client (e.g. bc-scan-2, a GCP box).
# Forwards the server host's loopback gateway to this client's loopback.
#
#   ./start-tunnel.sh <server-tailscale-name-or-ip> [user] [local-port]
#
# `tailscale ssh` has no -L flag: we use system ssh with
# `ProxyCommand tailscale nc`, which still authenticates via tailnet SSH
# (tailscaled runs sshd on the server host — no host sshd/keys needed).
set -euo pipefail

HOST="${1:?usage: start-tunnel.sh <server-tailscale-name> [ssh-user] [local-port]}"
SSH_USER="${2:-$USER}"
LOCAL_PORT="${3:-18080}"

command -v tailscale >/dev/null || { echo "tailscale required on the client"; exit 1; }
command -v ssh >/dev/null || { echo "openssh client required"; exit 1; }

if ! tailscale status --json | python3 -c "import json,sys; s=json.load(sys.stdin); peers=list((s.get('Peer') or {}).values())+ [s.get('Self') or {}]; import sys as _; _.exit(0 if any('$HOST' in (p.get('HostName','')+p.get('DNSName','')) for p in peers) else 1)"; then
  echo "peer '$HOST' not visible on this tailnet — check ACLs/tag sharing"
  exit 1
fi

if curl -sf -m 2 "http://127.0.0.1:$LOCAL_PORT/healthz" >/dev/null 2>&1; then
  echo "tunnel already serving on 127.0.0.1:$LOCAL_PORT"
  exit 0
fi

pkill -f "ssh.*-L.*${LOCAL_PORT}:127.0.0.1:8081" 2>/dev/null || true

nohup ssh -N \
  -L "${LOCAL_PORT}:127.0.0.1:8081" \
  -o ProxyCommand="tailscale nc %h %p" \
  -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 \
  -o ExitOnForwardFailure=yes \
  -o StrictHostKeyChecking=accept-new \
  "${SSH_USER}@${HOST}" >/tmp/commander-tunnel.log 2>&1 &
echo "tunnel pid $! (log /tmp/commander-tunnel.log)"

for _ in $(seq 1 30); do
  curl -sf -m 2 "http://127.0.0.1:$LOCAL_PORT/healthz" >/dev/null 2>&1 && break
  sleep 1
done
curl -sf -m 2 "http://127.0.0.1:$LOCAL_PORT/healthz" >/dev/null \
  || { echo "tunnel up but gateway unreachable; see /tmp/commander-tunnel.log"; exit 1; }

TOKEN=""
if [ -n "${COMMANDER_MCP_TOKEN:-}" ]; then TOKEN="$COMMANDER_MCP_TOKEN"; fi

cat <<EOF

tunnel up:  http://127.0.0.1:$LOCAL_PORT/mcp  (remote host's 127.0.0.1:8081)

wire up a client:
  opencode : see opencode.mcp.json in this directory
  devin    : devin mcp add commander --transport http \\
               --url http://127.0.0.1:$LOCAL_PORT/mcp \\
               --header "Authorization: Bearer \$COMMANDER_MCP_TOKEN"

then drive it:  node run-demo.mjs
EOF
