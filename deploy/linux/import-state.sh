#!/usr/bin/env bash
set -euo pipefail
BUNDLE=""; EXPECTED_HASH=""; MODE="replacement-device"; APPLY=0; RESTORE_SECRETS=0
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
STATE_ROOT="${XDG_STATE_HOME:-$HOME/.local/state}/chefgroep-commander"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
usage(){ echo "usage: $0 --bundle=FILE --sha256=HEX [--mode=replacement-device|same-device] [--apply] [--restore-secrets]" >&2; }
while [[ $# -gt 0 ]]; do case "$1" in --bundle=*) BUNDLE="${1#*=}";; --sha256=*) EXPECTED_HASH="${1#*=}";; --mode=*) MODE="${1#*=}";; --apply) APPLY=1;; --restore-secrets) RESTORE_SECRETS=1;; -h|--help) usage; exit 0;; *) usage; exit 2;; esac; shift; done
[[ -f "$BUNDLE" && "$EXPECTED_HASH" =~ ^[0-9a-fA-F]{64}$ && ( "$MODE" == replacement-device || "$MODE" == same-device ) ]] || { usage; exit 2; }
ACTUAL_HASH="$(sha256sum "$BUNDLE" | awk '{print $1}')"; [[ "${ACTUAL_HASH,,}" == "${EXPECTED_HASH,,}" ]] || { echo "state bundle sha256 mismatch" >&2; exit 1; }
if systemctl --user is-active --quiet chefgroep-commander.service 2>/dev/null; then echo "stop first-party service before state import; vendor may remain running" >&2; exit 1; fi
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
if tar -tzf "$BUNDLE" | awk 'BEGIN{bad=0} /^\//{bad=1} /(^|\/)\.\.($|\/)/{bad=1} END{exit bad?0:1}'; then echo "unsafe state bundle path" >&2; exit 1; fi
tar -xzf "$BUNDLE" -C "$STAGE"; [[ -f "$STAGE/state-manifest.json" && -f "$STAGE/SHA256SUMS" ]] || { echo "state manifest missing" >&2; exit 1; }
(cd "$STAGE" && sha256sum -c SHA256SUMS >/dev/null)
readarray -t META < <(node -e "const m=require(process.argv[1]); if(m.schema_version!==1||m.product!=='chefgroep-commander-state')process.exit(2); console.log(m.source_device_id||''); console.log(m.includes_secrets?'1':'0'); console.log(m.mode||'')" "$STAGE/state-manifest.json")
SOURCE_DEVICE_ID="${META[0]}"; BUNDLE_SECRETS="${META[1]}"; BUNDLE_MODE="${META[2]}"
[[ "$BUNDLE_MODE" == config || "$BUNDLE_MODE" == full ]] || { echo "state manifest mode invalid" >&2; exit 1; }
if [[ "$BUNDLE_SECRETS" == 1 && $RESTORE_SECRETS -ne 1 ]]; then echo "bundle contains secrets; pass --restore-secrets explicitly" >&2; exit 1; fi
printf 'verified_state_sha256=%s\nsource_device_id=%s\nimport_mode=%s\napply=%s\n' "$ACTUAL_HASH" "$SOURCE_DEVICE_ID" "$MODE" "$APPLY"
(( APPLY == 1 )) || { echo "dry-run verified; pass --apply to import"; exit 0; }
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"; BACKUP="$INSTALL_ROOT/migration-backups/$STAMP"; mkdir -p "$BACKUP"
[[ ! -d "$CONFIG_ROOT" ]] || cp -a "$CONFIG_ROOT" "$BACKUP/config"; [[ ! -d "$STATE_ROOT" ]] || cp -a "$STATE_ROOT" "$BACKUP/state"
mkdir -p "$CONFIG_ROOT" "$STATE_ROOT"; [[ ! -d "$STAGE/config" ]] || cp -a "$STAGE/config/." "$CONFIG_ROOT/"; [[ ! -d "$STAGE/state" ]] || cp -a "$STAGE/state/." "$STATE_ROOT/"
if [[ "$MODE" == replacement-device && -f "$CONFIG_ROOT/env" ]]; then
  sed -i '/^COMMANDER_DEVICE_ID=/d;/^COMMANDER_SESSION_ID=/d' "$CONFIG_ROOT/env"
fi
chmod 0700 "$CONFIG_ROOT" "$STATE_ROOT"; find "$CONFIG_ROOT" "$STATE_ROOT" -type f -exec chmod go-rwx {} +
printf 'imported=1\nbackup=%s\ndevice_identity=%s\n' "$BACKUP" "$([[ "$MODE" == same-device ]] && echo preserved || echo regenerated-on-next-start)"
