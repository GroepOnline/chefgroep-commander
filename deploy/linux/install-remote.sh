#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
SHA="$(git -C "$ROOT" rev-parse HEAD)"
TARGET=""
APPLY=0
START_MODE="none" # none | systemd | tmux
PORT="18791"
REMOTE_CWD='${HOME}'
REMOTE_ALLOWED='${HOME}'

usage() {
  cat <<'EOF' >&2
usage: deploy/linux/install-remote.sh --target=HOST [--apply] [--start|--tmux] [--port=N] [--cwd=PATH] [--allowed=PATHS]

Defaults to dry-run. --start uses the target user's systemd manager. --tmux starts a
side-by-side canary when a user bus is unavailable. Neither mode touches vendor Desktop Commander.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target=*) TARGET="${1#*=}" ;;
    --apply) APPLY=1 ;;
    --start) START_MODE=systemd ;;
    --tmux) START_MODE=tmux ;;
    --port=*) PORT="${1#*=}" ;;
    --cwd=*) REMOTE_CWD="${1#*=}" ;;
    --allowed=*) REMOTE_ALLOWED="${1#*=}" ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
  shift
done

[[ -n "$TARGET" ]] || { usage; exit 2; }
[[ "$PORT" =~ ^[0-9]+$ ]] && (( PORT >= 1 && PORT <= 65535 )) || {
  echo "invalid port: $PORT" >&2
  exit 2
}

printf 'target=%s\nsha=%s\napply=%s\nstart_mode=%s\nport=%s\nvendor_desktop_commander=untouched\n' \
  "$TARGET" "$SHA" "$APPLY" "$START_MODE" "$PORT"

if (( APPLY == 0 )); then
  echo 'dry-run only; pass --apply to copy the reviewed release'
  exit 0
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/release"
git -C "$ROOT" archive "$SHA" | tar -x -C "$STAGE/release"

fleet-ssh bash "$TARGET" 'mkdir -p "$HOME/.cache/chefgroep-commander-stage"'
fleet-ssh push-rsync "$STAGE/release/" "$TARGET:.cache/chefgroep-commander-stage/"

REMOTE_SCRIPT=$(cat <<'EOF'
set -euo pipefail
SHA="$1"
PORT="$2"
REMOTE_CWD="$3"
REMOTE_ALLOWED="$4"
START_MODE="$5"
STAGE="$HOME/.cache/chefgroep-commander-stage"
INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
RELEASE="$INSTALL_ROOT/releases/$SHA"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
UNIT_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

node_major="$( (env -u FORCE_COLOR node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0) | tr -cd '0-9')"
node_major="${node_major:-0}"
(( node_major >= 22 )) || { echo "node>=22 required (got $node_major)" >&2; exit 1; }

mkdir -p "$RELEASE" "$CONFIG_ROOT" "$UNIT_ROOT"
if [[ ! -f "$RELEASE/package.json" ]]; then
  cp -a "$STAGE/." "$RELEASE/"
fi
ln -sfn "$RELEASE" "$INSTALL_ROOT/current"
install -m 0644 "$RELEASE/deploy/linux/chefgroep-commander.service" "$UNIT_ROOT/chefgroep-commander.service"

cat >"$CONFIG_ROOT/env" <<ENV
COMMANDER_HOST=127.0.0.1
COMMANDER_PORT=$PORT
COMMANDER_CWD=$REMOTE_CWD
COMMANDER_ALLOWED_DIRS=$REMOTE_ALLOWED
ENV
chmod 0600 "$CONFIG_ROOT/env"

if [[ "$START_MODE" == systemd ]]; then
  uid="$(id -u)"
  runtime="/run/user/$uid"
  bus="$runtime/bus"
  [[ -S "$bus" ]] || { echo "user systemd bus unavailable: $bus" >&2; exit 1; }
  export XDG_RUNTIME_DIR="$runtime"
  export DBUS_SESSION_BUS_ADDRESS="unix:path=$bus"
  systemctl --user daemon-reload
  systemctl --user enable --now chefgroep-commander.service
elif [[ "$START_MODE" == tmux ]]; then
  command -v tmux >/dev/null 2>&1 || { echo 'tmux unavailable' >&2; exit 1; }
  tmux kill-session -t commander-canary 2>/dev/null || true
  tmux new-session -d -s commander-canary \
    "cd '$INSTALL_ROOT/current' && set -a && . '$CONFIG_ROOT/env' && set +a && exec node packages/gateway/src/cli.mjs"
fi

rm -rf "$STAGE"
printf 'installed_sha=%s\ncurrent=%s\nstart_mode=%s\nvendor_desktop_commander=untouched\n' \
  "$SHA" "$(readlink -f "$INSTALL_ROOT/current")" "$START_MODE"
EOF
)

fleet-ssh bash "$TARGET" "bash -s -- '$SHA' '$PORT' '$REMOTE_CWD' '$REMOTE_ALLOWED' '$START_MODE' <<'REMOTE'\n$REMOTE_SCRIPT\nREMOTE"

if [[ "$START_MODE" != none ]]; then
  "$(dirname "$0")/remote-doctor.sh" --target="$TARGET" --port="$PORT"
fi
