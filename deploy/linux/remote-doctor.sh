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

printf 'host=%s\n' "$(hostname)"
printf 'node=%s\n' "$(node --version 2>/dev/null || echo missing)"
printf 'current=%s\n' "$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || echo missing)"
if [[ -f "$CONFIG_ROOT/env" ]]; then printf 'config=present\n'; else printf 'config=missing\n'; fi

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
HEALTH_JSON="$health" REQUIRE_NATIVE="$REQUIRE_NATIVE" ALLOW_LOST="$ALLOW_LOST" node -e '
const h=JSON.parse(process.env.HEALTH_JSON||"{}"); const r=h.runtime||{};
const lost=Number(r.runtime?.jobs_lost||0)+Number(r.runtime?.tasks_lost||0);
const reasons=Array.isArray(r.degraded_reasons)?r.degraded_reasons.join(","):"";
for(const [k,v] of Object.entries({device_id:h.device_id||"",runtime_status:r.status||"unknown",execution_mode:r.execution_mode||"unknown",native_configured:Boolean(r.native?.configured),native_available:Boolean(r.native?.available),persistence_configured:Boolean(r.persistence?.configured),runtime_ledger:r.persistence?.runtime_ledger||"unknown",native_task_ledger:r.persistence?.native_task_ledger||"unknown",jobs_running:Number(r.runtime?.jobs_running||0),jobs_lost:Number(r.runtime?.jobs_lost||0),tasks_running:Number(r.runtime?.tasks_running||0),tasks_lost:Number(r.runtime?.tasks_lost||0),degraded_reasons:reasons})) console.log(`${k}=${v}`);
let fail=h.ok===false||r.status==="unhealthy";
if(process.env.REQUIRE_NATIVE==="1"&&r.execution_mode!=="native") fail=true;
if(process.env.REQUIRE_NATIVE==="1"&&process.env.ALLOW_LOST!=="1"&&lost>0) fail=true;
if(fail){console.error("FAIL cutover_health=not_ready");process.exit(1);}'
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
EOF
)

fleet-ssh bash "$TARGET" "bash -s -- '$PORT' '$REQUIRE_NATIVE' '$ALLOW_LOST' <<'REMOTE'\n$REMOTE\nREMOTE"
