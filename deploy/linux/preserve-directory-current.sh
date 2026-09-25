#!/usr/bin/env bash
# Move a non-symlink current tree aside so install-artifact.sh can activate a
# release symlink. Does not stop, start, or edit systemd units.
set -euo pipefail
APPLY=0
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$UNIT_INSTALL_ROOT}"
usage() { echo "usage: $0 [--apply]" >&2; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
  shift
done
# shellcheck source=deploy/linux/service-scope.sh
source "$SCRIPT_DIR/service-scope.sh"
read_commander_service_scope "$INSTALL_ROOT"
DEST="$INSTALL_ROOT/preserved-source"
BLOCKED="none"
if [[ "$SYSTEM_ACTIVE" == active || "$USER_ACTIVE" == active ]]; then
  BLOCKED="service-active"
fi
printf 'preserve_apply=%s\ncurrent_kind=%s\nservice_scope=%s\nblocked=%s\ndestination=%s\n' \
  "$APPLY" "$CURRENT_KIND" "$SCOPE" "$BLOCKED" "$DEST"
if [[ "$CURRENT_KIND" != directory ]]; then
  echo "current is not a directory; nothing to preserve" >&2
  exit 1
fi
if [[ -e "$DEST" || -L "$DEST" ]]; then
  echo "preserved-source already exists; refusing to overwrite the only rollback tree" >&2
  exit 1
fi
if [[ "$BLOCKED" != none ]]; then
  echo "refusing to move current while chefgroep-commander.service is active" >&2
  exit 1
fi
(( APPLY == 1 )) || { echo "dry-run; pass --apply after the service is stopped"; exit 0; }
mv -- "$INSTALL_ROOT/current" "$DEST"
echo "preserved=1"
