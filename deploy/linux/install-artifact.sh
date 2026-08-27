#!/usr/bin/env bash
set -euo pipefail
ARTIFACT=""; EXPECTED_HASH=""; EXPECTED_SHA=""; APPLY=0; ACTIVATE=0; START_MODE="none"; REQUIRE_NATIVE=0
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
UNIT_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
usage(){ echo "usage: $0 --artifact=FILE --sha256=HEX [--expected-sha=SHA] [--require-native] [--apply] [--activate] [--start|--restart]" >&2; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --artifact=*) ARTIFACT="${1#*=}";;
    --sha256=*) EXPECTED_HASH="${1#*=}";;
    --expected-sha=*) EXPECTED_SHA="${1#*=}";;
    --require-native) REQUIRE_NATIVE=1;;
    --apply) APPLY=1;;
    --activate) ACTIVATE=1;;
    --start) START_MODE=start;;
    --restart) START_MODE=restart;;
    -h|--help) usage; exit 0;;
    *) usage; exit 2;;
  esac
  shift
done
[[ -f "$ARTIFACT" && "$EXPECTED_HASH" =~ ^[0-9a-fA-F]{64}$ ]] || { usage; exit 2; }
ACTUAL_HASH="$(sha256sum "$ARTIFACT" | awk '{print $1}')"
[[ "${ACTUAL_HASH,,}" == "${EXPECTED_HASH,,}" ]] || { echo "artifact sha256 mismatch" >&2; exit 1; }
if tar -tzf "$ARTIFACT" | awk 'BEGIN{bad=0} /^\//{bad=1} /(^|\/)\.\.($|\/)/{bad=1} END{exit bad?0:1}'; then
  echo "unsafe artifact path" >&2; exit 1
fi
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
tar -xzf "$ARTIFACT" -C "$STAGE"
[[ -f "$STAGE/release-manifest.json" && -f "$STAGE/SHA256SUMS" ]] || { echo "release manifest missing" >&2; exit 1; }
(cd "$STAGE" && sha256sum -c SHA256SUMS >/dev/null)

readarray -t META < <(node - "$STAGE/release-manifest.json" <<'NODE'
const m=require(process.argv[2]);
if(m.product!=='chefgroep-commander'||![1,2].includes(m.schema_version))process.exit(2);
if(m.schema_version===2&&m.artifact_format!=='runtime-native-tar-gzip-v2')process.exit(2);
console.log(m.schema_version); console.log(m.git_sha||''); console.log(m.artifact_format||'');
console.log(m.native_target||''); console.log(m.commanderd_path||''); console.log(m.commanderd_sha256||'');
NODE
)
[[ ${#META[@]} -eq 6 ]] || { echo "release manifest invalid" >&2; exit 1; }
SCHEMA="${META[0]}"; SHA="${META[1]}"; FORMAT="${META[2]}"; NATIVE_TARGET="${META[3]}"; COMMANDERD_PATH="${META[4]}"; COMMANDERD_HASH="${META[5]}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "release git sha invalid" >&2; exit 1; }
[[ -z "$EXPECTED_SHA" || "$SHA" == "$EXPECTED_SHA" ]] || { echo "release git sha mismatch" >&2; exit 1; }

PROFILE=source
if [[ "$SCHEMA" == 2 ]]; then
  PROFILE=native
  [[ "$COMMANDERD_PATH" == "bin/commanderd" && "$COMMANDERD_HASH" =~ ^[0-9a-f]{64}$ ]] || { echo "native manifest invalid" >&2; exit 1; }
  [[ -f "$STAGE/$COMMANDERD_PATH" && -x "$STAGE/$COMMANDERD_PATH" ]] || { echo "native commanderd binary missing or not executable" >&2; exit 1; }
  ACTUAL_COMMANDERD_HASH="$(sha256sum "$STAGE/$COMMANDERD_PATH" | awk '{print $1}')"
  [[ "$ACTUAL_COMMANDERD_HASH" == "$COMMANDERD_HASH" ]] || { echo "native commanderd sha256 mismatch" >&2; exit 1; }
  case "$(uname -s):$(uname -m)" in
    Linux:x86_64) HOST_TARGET=x86_64-unknown-linux-gnu;;
    Linux:aarch64|Linux:arm64) HOST_TARGET=aarch64-unknown-linux-gnu;;
    *) echo "unsupported native host: $(uname -s)/$(uname -m)" >&2; exit 1;;
  esac
  [[ "$NATIVE_TARGET" == "$HOST_TARGET" ]] || { echo "native target mismatch: artifact=$NATIVE_TARGET host=$HOST_TARGET" >&2; exit 1; }
fi
(( REQUIRE_NATIVE == 0 || SCHEMA == 2 )) || { echo "native artifact required for cutover" >&2; exit 1; }
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
(( NODE_MAJOR >= 22 )) || { echo "node>=22 required (got $NODE_MAJOR)" >&2; exit 1; }
printf 'verified_sha=%s\nartifact_sha256=%s\nprofile=%s\nnative_target=%s\napply=%s\nactivate=%s\nstart_mode=%s\n' "$SHA" "$ACTUAL_HASH" "$PROFILE" "$NATIVE_TARGET" "$APPLY" "$ACTIVATE" "$START_MODE"
(( APPLY == 1 )) || { echo "dry-run verified; pass --apply to stage"; exit 0; }

mkdir -p "$INSTALL_ROOT/releases" "$CONFIG_ROOT" "$UNIT_ROOT"
RELEASE="$INSTALL_ROOT/releases/$SHA"
if [[ ! -d "$RELEASE" ]]; then
  TMP_RELEASE="$INSTALL_ROOT/releases/.${SHA}.tmp.$$"
  mkdir -p "$TMP_RELEASE"
  cp -a "$STAGE/." "$TMP_RELEASE/"
  chmod -R u+rwX,go-rwx "$TMP_RELEASE"
  [[ "$PROFILE" != native ]] || chmod 0755 "$TMP_RELEASE/bin/commanderd"
  mv "$TMP_RELEASE" "$RELEASE"
fi
install -m 0644 "$RELEASE/deploy/linux/chefgroep-commander.service" "$UNIT_ROOT/chefgroep-commander.service"
if [[ ! -f "$CONFIG_ROOT/env" ]]; then
  cat > "$CONFIG_ROOT/env" <<ENV
COMMANDER_HOST=127.0.0.1
COMMANDER_PORT=18791
COMMANDER_CWD=$HOME
COMMANDER_ALLOWED_DIRS=$HOME
COMMANDER_JOBS_DIR=$HOME/.local/state/chefgroep-commander/jobs
ENV
  chmod 0600 "$CONFIG_ROOT/env"
fi

set_native_config() {
  local mode="$1" file="$CONFIG_ROOT/env" value="$INSTALL_ROOT/current/bin/commanderd"
  node - "$file" "$mode" "$value" <<'NODE'
const fs=require('node:fs'); const [file,mode,value]=process.argv.slice(2);
let lines=fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean);
lines=lines.filter((line)=>!line.startsWith('COMMANDER_COMMANDERD_BIN='));
if(mode==='native') lines.push(`COMMANDER_COMMANDERD_BIN=${value}`);
fs.writeFileSync(file,`${lines.join('\n')}\n`,{mode:0o600});
NODE
  chmod 0600 "$file"
}

if (( ACTIVATE == 1 )); then
  CURRENT="$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)"
  if [[ -n "$CURRENT" && "$CURRENT" != "$RELEASE" ]]; then ln -sfn "$CURRENT" "$INSTALL_ROOT/previous"; fi
  ln -sfn "$RELEASE" "$INSTALL_ROOT/.current.new"; mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
  set_native_config "$PROFILE"
fi
if [[ "$START_MODE" != none && $ACTIVATE -ne 1 ]]; then echo "--start/--restart requires --activate" >&2; exit 1; fi
if [[ "$START_MODE" != none ]]; then
  systemctl --user daemon-reload
  if [[ "$START_MODE" == start ]]; then
    systemctl --user enable --now chefgroep-commander.service
  else
    systemctl --user enable chefgroep-commander.service
    systemctl --user restart chefgroep-commander.service
  fi
fi
printf 'staged_sha=%s\ncurrent=%s\nprevious=%s\nprofile=%s\nvendor_desktop_commander=untouched\n' "$SHA" "$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)" "$(readlink -f "$INSTALL_ROOT/previous" 2>/dev/null || true)" "$PROFILE"
