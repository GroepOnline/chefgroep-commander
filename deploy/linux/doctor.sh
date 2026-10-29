#!/usr/bin/env bash
set -euo pipefail

REQUIRE_NATIVE=0
ALLOW_LOST=0
usage(){ echo "usage: $0 [--require-native] [--allow-lost]" >&2; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --require-native) REQUIRE_NATIVE=1 ;;
    --allow-lost) ALLOW_LOST=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
  shift
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
if [[ -f "$CONFIG_ROOT/env" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$CONFIG_ROOT/env"
  set +a
fi
HOST="${COMMANDER_HOST:-127.0.0.1}"
PORT="${COMMANDER_PORT:-18791}"

NODE_MAJOR="$(env -u FORCE_COLOR node -p 'Number(process.versions.node.split(".")[0])' | tr -cd '0-9')"
if (( NODE_MAJOR < 22 )); then
  echo "FAIL node_major=$NODE_MAJOR expected>=22" >&2
  exit 1
fi

# shellcheck source=deploy/linux/service-scope.sh
source "$SCRIPT_DIR/service-scope.sh"
read_commander_service_scope "$INSTALL_ROOT"
if [[ "$SCOPE" == system ]]; then
  ACTIVE="$(systemctl is-active chefgroep-commander.service 2>/dev/null || true)"
  ENABLED="$(systemctl is-enabled chefgroep-commander.service 2>/dev/null || true)"
else
  ACTIVE="$(systemctl --user is-active chefgroep-commander.service 2>/dev/null || true)"
  ENABLED="$(systemctl --user is-enabled chefgroep-commander.service 2>/dev/null || true)"
fi
CURRENT="$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || echo missing)"
DOCTOR_ARGS=()
(( REQUIRE_NATIVE == 1 )) && DOCTOR_ARGS+=(--require-native)
(( ALLOW_LOST == 1 )) && DOCTOR_ARGS+=(--allow-lost)

printf 'service_scope=%s\nservice_active=%s\nservice_enabled=%s\ncurrent=%s\n' "$SCOPE" "$ACTIVE" "$ENABLED" "$CURRENT"

set +e
HEALTH="$(curl --fail --silent --show-error --max-time 2 "http://$HOST:$PORT/healthz")"
CURL_STATUS=$?
set -e

GATE=0
if [[ "$CURL_STATUS" -eq 0 && -n "${HEALTH:-}" ]]; then
  printf 'health=%s\n' "$HEALTH"
  set +eu
  printf '%s' "$HEALTH" | node "$SCRIPT_DIR/doctor-health.mjs" "${DOCTOR_ARGS[@]}"
  GATE=$?
  set -eu
else
  printf 'health=unavailable\n'
  set +eu
  node "$SCRIPT_DIR/doctor-health.mjs" --offline "${DOCTOR_ARGS[@]}"
  set -eu
  # An unavailable live health endpoint is never cutover-ready, even when
  # offline diagnostics themselves can be parsed successfully.
  GATE=1
fi

printf 'listen='; ss -ltn "( sport = :$PORT )" | tail -n +2 || true
printf 'vendor_desktop_commander='; pgrep -af 'desktop-commander/dist/index.js' || true
ADAPTER_STATUS="${COMMANDER_INGRESS_STATUS_FILE:-}"
if [[ -z "$ADAPTER_STATUS" ]]; then
  ADAPTER_STATUS="${XDG_STATE_HOME:-$HOME/.local/state}/chefgroep-commander/ingress-status.json"
fi
if [[ -f "$ADAPTER_STATUS" ]]; then
  printf 'adapter_status_file=%s\n' "$ADAPTER_STATUS"
  node --input-type=module - "$ADAPTER_STATUS" <<'JS' || true
import fs from 'node:fs';
const file = process.argv[2];
try {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const fields = [
    ['adapter_id', data.adapter_id ?? ''],
    ['adapter_type', data.type ?? ''],
    ['adapter_state', data.state ?? ''],
    ['adapter_healthy', data.healthy ?? ''],
    ['adapter_ready', data.ready ?? ''],
    ['adapter_connections', data.connections ?? ''],
    ['adapter_reconnect_count', data.reconnect_count ?? ''],
    ['adapter_last_error_class', data.last_error_class ?? ''],
    ['adapter_started_at', data.started_at ?? ''],
    ['adapter_version', data.version ?? ''],
  ];
  for (const [key, value] of fields) process.stdout.write(`${key}=${value}\n`);
  process.stdout.write('adapter_health_is_not_commander_health=true\n');
} catch (err) {
  process.stdout.write(`adapter_status_unreadable=${err instanceof Error ? err.message : String(err)}\n`);
}
JS
else
  printf 'adapter_id=\nadapter_type=\nadapter_state=absent\nadapter_healthy=false\nadapter_ready=false\nadapter_health_is_not_commander_health=true\n'
fi

# Update awareness (report only; never gates doctor). Exit 3 = update available.
if [[ -x "$SCRIPT_DIR/update.sh" ]]; then
  UPDATE_STATUS=0
  "$SCRIPT_DIR/update.sh" --check >/dev/null 2>&1 || UPDATE_STATUS=$?
  case "$UPDATE_STATUS" in
    0) printf 'update_status=current\n';;
    3) printf 'update_status=available\n';;
    *) printf 'update_status=unknown\n';;
  esac
fi

exit "$GATE"
