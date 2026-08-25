#!/usr/bin/env bash
set -euo pipefail

CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
if [[ -f "$CONFIG_ROOT/env" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$CONFIG_ROOT/env"
  set +a
fi
HOST="${COMMANDER_HOST:-127.0.0.1}"
PORT="${COMMANDER_PORT:-18791}"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if (( NODE_MAJOR < 22 )); then
  echo "FAIL node_major=$NODE_MAJOR expected>=22" >&2
  exit 1
fi

ACTIVE="$(systemctl --user is-active chefgroep-commander.service 2>/dev/null || true)"
ENABLED="$(systemctl --user is-enabled chefgroep-commander.service 2>/dev/null || true)"
HEALTH="$(curl --fail --silent --show-error --max-time 2 "http://$HOST:$PORT/healthz")"

printf 'service_active=%s\nservice_enabled=%s\nhealth=%s\n' "$ACTIVE" "$ENABLED" "$HEALTH"
printf 'listen='; ss -ltn "( sport = :$PORT )" | tail -n +2 || true
printf 'vendor_desktop_commander='; pgrep -af 'desktop-commander/dist/index.js' || true
