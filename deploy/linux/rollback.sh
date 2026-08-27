#!/usr/bin/env bash
set -euo pipefail
TO=""; APPLY=0; RESTART=0
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
usage(){ echo "usage: $0 --to=previous|vendor|GIT_SHA [--apply] [--restart]" >&2; }
while [[ $# -gt 0 ]]; do case "$1" in --to=*) TO="${1#*=}";; --apply) APPLY=1;; --restart) RESTART=1;; -h|--help) usage; exit 0;; *) usage; exit 2;; esac; shift; done
[[ -n "$TO" ]] || { usage; exit 2; }
if [[ "$TO" == vendor ]]; then
  echo "rollback_target=vendor"; echo "action=stop-first-party-only"; (( APPLY == 1 )) || exit 0
  systemctl --user disable --now chefgroep-commander.service 2>/dev/null || true
  pgrep -af 'desktop-commander/dist/index.js' >/dev/null || { echo "vendor runtime not detected; manual vendor recovery required" >&2; exit 1; }
  echo "vendor_desktop_commander=running"; exit 0
fi
if [[ "$TO" == previous ]]; then TARGET="$(readlink -f "$INSTALL_ROOT/previous" 2>/dev/null || true)"; else TARGET="$INSTALL_ROOT/releases/$TO"; fi
[[ -d "$TARGET" && -f "$TARGET/release-manifest.json" ]] || { echo "rollback release not found" >&2; exit 1; }
SHA="$(node -e "const m=require(process.argv[1]); process.stdout.write(m.git_sha||'')" "$TARGET/release-manifest.json")"
[[ "$(basename "$TARGET")" == "$SHA" ]] || { echo "rollback release identity mismatch" >&2; exit 1; }
printf 'rollback_target=%s\nrelease=%s\napply=%s\n' "$SHA" "$TARGET" "$APPLY"
(( APPLY == 1 )) || exit 0
CURRENT="$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)"
ln -sfn "$TARGET" "$INSTALL_ROOT/.current.new"; mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
[[ -z "$CURRENT" || "$CURRENT" == "$TARGET" ]] || ln -sfn "$CURRENT" "$INSTALL_ROOT/previous"
if (( RESTART == 1 )); then systemctl --user restart chefgroep-commander.service; fi
echo "current=$(readlink -f "$INSTALL_ROOT/current")"
