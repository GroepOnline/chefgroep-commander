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
REMOTE_PORT="${COMMANDER_DEMO_REMOTE_PORT:-8081}"

command -v tailscale >/dev/null || { echo "tailscale required on the client"; exit 1; }
command -v ssh >/dev/null || { echo "openssh client required"; exit 1; }
command -v python3 >/dev/null || { echo "python3 required (tailnet peer probe)"; exit 1; }

# HOST goes via argv, never into the Python source, so a crafted hostname
# cannot inject code. Match HostName/DNSName (substring, e.g. short name vs
# FQDN) and the peer's TailscaleIPs (exact).
if ! tailscale status --json | python3 -c '
import json, sys
host = sys.argv[1]
status = json.load(sys.stdin)
peers = list((status.get("Peer") or {}).values()) + [status.get("Self") or {}]
for peer in peers:
    names = [peer.get("HostName") or "", peer.get("DNSName") or ""]
    ips = peer.get("TailscaleIPs") or []
    if host in ips or any(host in name for name in names):
        sys.exit(0)
sys.exit(1)
' "$HOST"; then
  echo "peer '$HOST' not visible on this tailnet — check ACLs/tag sharing"
  exit 1
fi

# A bare port-open check can hit any local listener; require the commander
# gateway's healthz marker so a foreign service is not mistaken for a tunnel.
gateway_marker() {
  curl -sf -m 2 "http://127.0.0.1:$1/healthz" 2>/dev/null \
    | grep -q 'chefgroep-commander-gateway'
}

if gateway_marker "$LOCAL_PORT"; then
  echo "tunnel already serving on 127.0.0.1:$LOCAL_PORT"
  exit 0
fi

pkill -f "ssh.*-L.*${LOCAL_PORT}:127.0.0.1:${REMOTE_PORT}" 2>/dev/null || true

nohup ssh -N \
  -L "${LOCAL_PORT}:127.0.0.1:${REMOTE_PORT}" \
  -o ProxyCommand="tailscale nc %h %p" \
  -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 \
  -o ExitOnForwardFailure=yes \
  -o StrictHostKeyChecking=accept-new \
  "${SSH_USER}@${HOST}" >/tmp/commander-tunnel.log 2>&1 &
echo "tunnel pid $! (log /tmp/commander-tunnel.log)"

for _ in $(seq 1 30); do
  gateway_marker "$LOCAL_PORT" && break
  sleep 1
done
gateway_marker "$LOCAL_PORT" \
  || { echo "tunnel up but gateway unreachable; see /tmp/commander-tunnel.log"; exit 1; }

cat <<EOF

tunnel up:  http://127.0.0.1:$LOCAL_PORT/mcp  (remote host's 127.0.0.1:$REMOTE_PORT)

wire up a client:
  opencode : see opencode.mcp.json in this directory
  devin    : devin mcp add commander --transport http \\
               --url http://127.0.0.1:$LOCAL_PORT/mcp \\
               --header "Authorization: Bearer \$COMMANDER_MCP_TOKEN"

then drive it:  node run-demo.mjs
EOF
