#!/usr/bin/env bash
set -euo pipefail
TO=""; APPLY=0; RESTART=0
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$UNIT_INSTALL_ROOT}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
usage(){ echo "usage: $0 --to=previous|vendor|GIT_SHA [--apply] [--restart]" >&2; }
while [[ $# -gt 0 ]]; do case "$1" in --to=*) TO="${1#*=}";; --apply) APPLY=1;; --restart) RESTART=1;; -h|--help) usage; exit 0;; *) usage; exit 2;; esac; shift; done
[[ -n "$TO" ]] || { usage; exit 2; }
canonical_path() {
  node -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' "$1"
}
assert_unit_install_root() {
  local expected actual
  expected="$(canonical_path "$UNIT_INSTALL_ROOT")"
  actual="$(canonical_path "$INSTALL_ROOT")"
  if [[ "$actual" != "$expected" ]]; then
    echo "COMMANDER_INSTALL_ROOT=$INSTALL_ROOT diverges from unit path $UNIT_INSTALL_ROOT; refusing to write a binary the unit will not exec" >&2
    exit 1
  fi
}
# shellcheck source=deploy/linux/service-scope.sh
source "$SCRIPT_DIR/service-scope.sh"
read_commander_service_scope "$INSTALL_ROOT"
if [[ "$USER_START_ALLOWED" != yes ]]; then
  if (( RESTART == 1 )); then
    echo "refusing restart: chefgroep-commander.service scope=${SCOPE}; systemctl --user would not restart the system unit" >&2
    exit 1
  fi
  if [[ "$TO" == vendor && "$APPLY" == 1 ]]; then
    echo "refusing vendor rollback: scope=${SCOPE}; systemctl --user would not stop the system unit" >&2
    exit 1
  fi
fi
if [[ "$TO" == vendor ]]; then
  echo "rollback_target=vendor"; echo "action=stop-first-party-only"; (( APPLY == 1 )) || exit 0
  systemctl --user disable --now chefgroep-commander.service 2>/dev/null || true
  pgrep -af 'desktop-commander/dist/index.js' >/dev/null || { echo "vendor runtime not detected; manual vendor recovery required" >&2; exit 1; }
  echo "vendor_desktop_commander=running"; exit 0
fi
if [[ "$TO" == previous ]]; then TARGET="$(readlink -f "$INSTALL_ROOT/previous" 2>/dev/null || true)"; else TARGET="$INSTALL_ROOT/releases/$TO"; fi
[[ -d "$TARGET" && -f "$TARGET/release-manifest.json" ]] || { echo "rollback release not found" >&2; exit 1; }
SHA=""; PROFILE=""
while IFS= read -r line; do
  [[ "$line" == *=* ]] || continue
  case "${line%%=*}" in
    git_sha) SHA="${line#git_sha=}";;
    profile) PROFILE="${line#profile=}";;
  esac
done < <(node "$SCRIPT_DIR/read-release-manifest.mjs" "$TARGET/release-manifest.json")
[[ -n "$SHA" && -n "$PROFILE" ]] || { echo "rollback manifest invalid" >&2; exit 1; }
[[ "$(basename "$TARGET")" == "$SHA" ]] || { echo "rollback release identity mismatch" >&2; exit 1; }
if [[ "$PROFILE" == native ]]; then
  [[ -x "$TARGET/bin/commanderd" ]] || { echo "rollback native binary missing" >&2; exit 1; }
fi
printf 'rollback_target=%s\nrelease=%s\nprofile=%s\napply=%s\n' "$SHA" "$TARGET" "$PROFILE" "$APPLY"
(( APPLY == 1 )) || exit 0
assert_unit_install_root
[[ -f "$CONFIG_ROOT/env" ]] || { echo "runtime config missing" >&2; exit 1; }
CURRENT="$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)"
ln -sfn "$TARGET" "$INSTALL_ROOT/.current.new"; mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
[[ -z "$CURRENT" || "$CURRENT" == "$TARGET" ]] || ln -sfn "$CURRENT" "$INSTALL_ROOT/previous"
node "$SCRIPT_DIR/rewrite-commander-env.mjs" "$CONFIG_ROOT/env" "$PROFILE" "$INSTALL_ROOT/current/bin/commanderd" || {
  echo "env rewrite failed after current switch; restoring previous current" >&2
  if [[ -n "$CURRENT" ]]; then
    ln -sfn "$CURRENT" "$INSTALL_ROOT/.current.new"
    mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
  else
    rm -f "$INSTALL_ROOT/current"
  fi
  exit 1
}
if (( RESTART == 1 )); then systemctl --user restart chefgroep-commander.service; fi
echo "current=$(readlink -f "$INSTALL_ROOT/current")"
