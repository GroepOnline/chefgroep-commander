#!/usr/bin/env bash
set -euo pipefail

TARGET=""
PORT="18791"
REQUIRE_NATIVE=0
ALLOW_LOST=0

usage() {
  echo "usage: $0 --target=HOST [--port=N] [--require-native] [--allow-lost]" >&2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target=*) TARGET="${1#*=}" ;;
    --port=*) PORT="${1#*=}" ;;
    --require-native) REQUIRE_NATIVE=1 ;;
    --allow-lost) ALLOW_LOST=1 ;;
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
REQUIRE_NATIVE="$2"
ALLOW_LOST="$3"
INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
DOCTOR_JS="$INSTALL_ROOT/current/deploy/linux/doctor-health.mjs"

printf 'host=%s\n' "$(hostname)"
printf 'node=%s\n' "$(node --version 2>/dev/null || echo missing)"
printf 'current=%s\n' "$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || echo missing)"
if [[ -f "$CONFIG_ROOT/env" ]]; then
  printf 'config=present\n'
  set -a
  # shellcheck disable=SC1090
  source "$CONFIG_ROOT/env"
  set +a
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

DOCTOR_ARGS=()
[[ "$REQUIRE_NATIVE" == "1" ]] && DOCTOR_ARGS+=(--require-native)
[[ "$ALLOW_LOST" == "1" ]] && DOCTOR_ARGS+=(--allow-lost)

set +e
health="$(curl --fail --silent --show-error --max-time 3 "http://127.0.0.1:$PORT/healthz")"
curl_status=$?
set -e

GATE=0
if [[ "$curl_status" -eq 0 && -n "${health:-}" && -f "$DOCTOR_JS" ]]; then
  printf 'health=%s\n' "$health"
  set +eu
  printf '%s' "$health" | node "$DOCTOR_JS" "${DOCTOR_ARGS[@]}"
  GATE=$?
  set -eu
else
  printf 'health=unavailable\n'
  if [[ -f "$DOCTOR_JS" ]]; then
    set +eu
    node "$DOCTOR_JS" --offline "${DOCTOR_ARGS[@]}"
    set -eu
  fi
  GATE=1
fi

printf 'listen='; ss -ltn "( sport = :$PORT )" | tail -n +2 || true

if command -v tailscale >/dev/null 2>&1; then
  printf 'tailscale_dns='; tailscale status --json | node -e '
let d=""; process.stdin.on("data",c=>d+=c); process.stdin.on("end",()=>{const j=JSON.parse(d);process.stdout.write((j.Self?.DNSName||"").replace(/\.$/,""));});'
  printf '\ntailscale_serve='; tailscale serve status 2>/dev/null | tr '\n' ' ' || true
  printf '\n'
else
  printf 'tailscale_dns=unavailable\ntailscale_serve=unavailable\n'
fi
printf 'vendor_desktop_commander='; pgrep -af 'desktop-commander/dist/index.js' || true
exit "$GATE"
EOF
)

fleet-ssh bash "$TARGET" "bash -s -- '$PORT' '$REQUIRE_NATIVE' '$ALLOW_LOST' <<'REMOTE'\n$REMOTE\nREMOTE"
