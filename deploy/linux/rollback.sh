#!/usr/bin/env bash
set -euo pipefail
TO=""; APPLY=0; RESTART=0
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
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
readarray -t META < <(node - "$TARGET/release-manifest.json" <<'NODE'
const m=require(process.argv[2]); if(m.product!=='chefgroep-commander'||![1,2].includes(m.schema_version))process.exit(2);
console.log(m.git_sha||''); console.log(m.schema_version===2&&m.artifact_format==='runtime-native-tar-gzip-v2'?'native':'source');
NODE
)
[[ ${#META[@]} -eq 2 ]] || { echo "rollback manifest invalid" >&2; exit 1; }
SHA="${META[0]}"; PROFILE="${META[1]}"
[[ "$(basename "$TARGET")" == "$SHA" ]] || { echo "rollback release identity mismatch" >&2; exit 1; }
if [[ "$PROFILE" == native ]]; then
  [[ -x "$TARGET/bin/commanderd" ]] || { echo "rollback native binary missing" >&2; exit 1; }
fi
printf 'rollback_target=%s\nrelease=%s\nprofile=%s\napply=%s\n' "$SHA" "$TARGET" "$PROFILE" "$APPLY"
(( APPLY == 1 )) || exit 0
[[ -f "$CONFIG_ROOT/env" ]] || { echo "runtime config missing" >&2; exit 1; }
CURRENT="$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)"
ln -sfn "$TARGET" "$INSTALL_ROOT/.current.new"; mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
[[ -z "$CURRENT" || "$CURRENT" == "$TARGET" ]] || ln -sfn "$CURRENT" "$INSTALL_ROOT/previous"
node - "$CONFIG_ROOT/env" "$PROFILE" "$INSTALL_ROOT/current/bin/commanderd" <<'NODE'
const fs=require('node:fs'); const [file,profile,value]=process.argv.slice(2);
let lines=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).filter((line)=>!line.startsWith('COMMANDER_COMMANDERD_BIN='));
if(profile==='native') lines.push(`COMMANDER_COMMANDERD_BIN=${value}`);
fs.writeFileSync(file,`${lines.join('\n')}\n`,{mode:0o600});
NODE
chmod 0600 "$CONFIG_ROOT/env"
if (( RESTART == 1 )); then systemctl --user restart chefgroep-commander.service; fi
echo "current=$(readlink -f "$INSTALL_ROOT/current")"
