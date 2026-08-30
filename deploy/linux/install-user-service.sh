#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
SHA="$(git -C "$ROOT" rev-parse HEAD)"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
UNIT_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
RELEASE="$INSTALL_ROOT/releases/$SHA"

mkdir -p "$RELEASE" "$CONFIG_ROOT" "$UNIT_ROOT"
if [[ ! -f "$RELEASE/package.json" ]]; then
  git -C "$ROOT" archive "$SHA" | tar -x -C "$RELEASE"
fi
ln -sfn "$RELEASE" "$INSTALL_ROOT/current"
install -m 0644 "$ROOT/deploy/linux/chefgroep-commander.service" "$UNIT_ROOT/chefgroep-commander.service"

if [[ ! -f "$CONFIG_ROOT/env" ]]; then
  cat >"$CONFIG_ROOT/env" <<EOF
COMMANDER_HOST=127.0.0.1
COMMANDER_PORT=18791
COMMANDER_CWD=$HOME/Documents/Github
COMMANDER_ALLOWED_DIRS=$HOME/Documents/Github:$HOME/.herdr/worktrees
COMMANDER_JOBS_DIR=$HOME/.local/state/chefgroep-commander/jobs
EOF
  chmod 0600 "$CONFIG_ROOT/env"
fi

node "$ROOT/deploy/linux/ensure-runtime-env.mjs" "$CONFIG_ROOT/env" "$HOME/.local/state/chefgroep-commander/jobs"
CURRENT_PROFILE=source
if [[ -f "$INSTALL_ROOT/current/release-manifest.json" && ! -L "$INSTALL_ROOT/current/release-manifest.json" ]]; then
  CURRENT_PROFILE=""
  while IFS= read -r line; do
    [[ "$line" == *=* ]] || continue
    case "${line%%=*}" in
      profile) CURRENT_PROFILE="${line#profile=}";;
    esac
  done < <(node "$ROOT/deploy/linux/read-release-manifest.mjs" "$INSTALL_ROOT/current/release-manifest.json")
  [[ "$CURRENT_PROFILE" == native || "$CURRENT_PROFILE" == source ]] || { echo "current release manifest invalid" >&2; exit 1; }
fi
if [[ "$CURRENT_PROFILE" == native ]]; then
  node "$ROOT/deploy/linux/rewrite-commander-env.mjs" "$CONFIG_ROOT/env" native "$INSTALL_ROOT/current/bin/commanderd"
else
  node "$ROOT/deploy/linux/rewrite-commander-env.mjs" "$CONFIG_ROOT/env" source
fi

systemctl --user daemon-reload
case "${1:-}" in
  --start) systemctl --user enable --now chefgroep-commander.service ;;
  --restart) systemctl --user enable chefgroep-commander.service; systemctl --user restart chefgroep-commander.service ;;
  "") ;;
  *) echo "usage: $0 [--start|--restart]" >&2; exit 2 ;;
esac

printf 'installed_sha=%s\ncurrent=%s\nunit=chefgroep-commander.service\nvendor_desktop_commander=untouched\n' \
  "$SHA" "$(readlink -f "$INSTALL_ROOT/current")"
