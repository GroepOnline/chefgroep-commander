#!/usr/bin/env bash
set -euo pipefail

TARGET=""
PORT="18791"

usage() {
  echo "usage: $0 --target=HOST [--port=N]" >&2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target=*) TARGET="${1#*=}" ;;
    --port=*) PORT="${1#*=}" ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
  shift
done

[[ -n "$TARGET" ]] || { usage; exit 2; }
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "invalid port: $PORT" >&2; exit 2; }

REMOTE=$(cat <<'EOF'
set -euo pipefail
PORT="$1"
INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"

printf 'host=%s\n' "$(hostname)"
printf 'node=%s\n' "$(node --version 2>/dev/null || echo missing)"
printf 'current=%s\n' "$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || echo missing)"
if [[ -f "$CONFIG_ROOT/env" ]]; then
  printf 'config=present\n'
else
  printf 'config=missing\n'
fi

active=unavailable
enabled=unavailable
uid="$(id -u)"
if [[ -S "/run/user/$uid/bus" ]]; then
  export XDG_RUNTIME_DIR="/run/user/$uid"
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  active="$(systemctl --user is-active chefgroep-commander.service 2>/dev/null || true)"
  enabled="$(systemctl --user is-enabled chefgroep-commander.service 2>/dev/null || true)"
fi
printf 'service_active=%s\nservice_enabled=%s\n' "$active" "$enabled"
printf 'tmux_canary='; tmux has-session -t commander-canary 2>/dev/null && echo active || echo inactive

health="$(curl --fail --silent --show-error --max-time 3 "http://127.0.0.1:$PORT/healthz")"
printf 'health=%s\n' "$health"
printf 'device_id='; printf '%s' "$health" | node -e '
let d=""; process.stdin.on("data",c=>d+=c); process.stdin.on("end",()=>process.stdout.write(JSON.parse(d).device_id||""));'
printf '\nlisten='; ss -ltn "( sport = :$PORT )" | tail -n +2 || true

if command -v tailscale >/dev/null 2>&1; then
  printf 'tailscale_dns='; tailscale status --json | node -e '
let d=""; process.stdin.on("data",c=>d+=c); process.stdin.on("end",()=>{
 const j=JSON.parse(d); process.stdout.write((j.Self?.DNSName||"").replace(/\.$/,""));
});'
  printf '\ntailscale_serve='; tailscale serve status 2>/dev/null | tr '\n' ' ' || true
  printf '\n'
else
  printf 'tailscale_dns=unavailable\ntailscale_serve=unavailable\n'
fi
printf 'vendor_desktop_commander='; pgrep -af 'desktop-commander/dist/index.js' || true
EOF
)

fleet-ssh bash "$TARGET" "bash -s -- '$PORT' <<'REMOTE'\n$REMOTE\nREMOTE"
