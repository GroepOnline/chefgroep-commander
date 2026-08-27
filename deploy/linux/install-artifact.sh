#!/usr/bin/env bash
set -euo pipefail
ARTIFACT=""; EXPECTED_HASH=""; EXPECTED_SHA=""; APPLY=0; ACTIVATE=0; START_MODE="none"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
UNIT_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
usage(){ echo "usage: $0 --artifact=FILE --sha256=HEX [--expected-sha=SHA] [--apply] [--activate] [--start|--restart]" >&2; }
while [[ $# -gt 0 ]]; do
 case "$1" in
  --artifact=*) ARTIFACT="${1#*=}";; --sha256=*) EXPECTED_HASH="${1#*=}";; --expected-sha=*) EXPECTED_SHA="${1#*=}";;
  --apply) APPLY=1;; --activate) ACTIVATE=1;; --start) START_MODE=start;; --restart) START_MODE=restart;; -h|--help) usage; exit 0;; *) usage; exit 2;;
 esac; shift
done
[[ -f "$ARTIFACT" && "$EXPECTED_HASH" =~ ^[0-9a-fA-F]{64}$ ]] || { usage; exit 2; }
ACTUAL_HASH="$(sha256sum "$ARTIFACT" | awk '{print $1}')"
[[ "${ACTUAL_HASH,,}" == "${EXPECTED_HASH,,}" ]] || { echo "artifact sha256 mismatch" >&2; exit 1; }
# Reject absolute/traversal members before extraction.
if tar -tzf "$ARTIFACT" | awk 'BEGIN{bad=0} /^\//{bad=1} /(^|\/)\.\.($|\/)/{bad=1} END{exit bad?0:1}'; then
  echo "unsafe artifact path" >&2; exit 1
fi
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
tar -xzf "$ARTIFACT" -C "$STAGE"
[[ -f "$STAGE/release-manifest.json" && -f "$STAGE/SHA256SUMS" ]] || { echo "release manifest missing" >&2; exit 1; }
(cd "$STAGE" && sha256sum -c SHA256SUMS >/dev/null)
SHA="$(node -e "const m=require(process.argv[1]); if(m.schema_version!==1||m.product!=='chefgroep-commander')process.exit(2); process.stdout.write(m.git_sha)" "$STAGE/release-manifest.json")"
[[ -z "$EXPECTED_SHA" || "$SHA" == "$EXPECTED_SHA" ]] || { echo "release git sha mismatch" >&2; exit 1; }
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
(( NODE_MAJOR >= 22 )) || { echo "node>=22 required (got $NODE_MAJOR)" >&2; exit 1; }
printf 'verified_sha=%s\nartifact_sha256=%s\napply=%s\nactivate=%s\nstart_mode=%s\n' "$SHA" "$ACTUAL_HASH" "$APPLY" "$ACTIVATE" "$START_MODE"
(( APPLY == 1 )) || { echo "dry-run verified; pass --apply to stage"; exit 0; }
mkdir -p "$INSTALL_ROOT/releases" "$CONFIG_ROOT" "$UNIT_ROOT"
RELEASE="$INSTALL_ROOT/releases/$SHA"
if [[ ! -d "$RELEASE" ]]; then
  TMP_RELEASE="$INSTALL_ROOT/releases/.${SHA}.tmp.$$"; mkdir -p "$TMP_RELEASE"; cp -a "$STAGE/." "$TMP_RELEASE/"; chmod -R u+rwX,go-rwx "$TMP_RELEASE"; mv "$TMP_RELEASE" "$RELEASE"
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
if (( ACTIVATE == 1 )); then
  CURRENT="$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)"
  if [[ -n "$CURRENT" && "$CURRENT" != "$RELEASE" ]]; then ln -sfn "$CURRENT" "$INSTALL_ROOT/previous"; fi
  ln -sfn "$RELEASE" "$INSTALL_ROOT/.current.new"; mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
fi
if [[ "$START_MODE" != none && $ACTIVATE -ne 1 ]]; then echo "--start/--restart requires --activate" >&2; exit 1; fi
if [[ "$START_MODE" != none ]]; then
  systemctl --user daemon-reload
  if [[ "$START_MODE" == start ]]; then systemctl --user enable --now chefgroep-commander.service; else systemctl --user enable chefgroep-commander.service; systemctl --user restart chefgroep-commander.service; fi
fi
printf 'staged_sha=%s\ncurrent=%s\nprevious=%s\nvendor_desktop_commander=untouched\n' "$SHA" "$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)" "$(readlink -f "$INSTALL_ROOT/previous" 2>/dev/null || true)"
