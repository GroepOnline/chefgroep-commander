#!/usr/bin/env bash
# Commander update entrypoint.
#
#   update.sh --check   report installed vs latest GitHub Release (exit 3 = update available)
#   update.sh --apply   download + digest-verify the latest release and run
#                       install-artifact.sh --apply --activate
#
# Auto-update is opt-in and OFF by default: --apply additionally requires
# COMMANDER_AUTO_UPDATE=1 (config env file) or an explicit --confirm on the
# command line. Checks never mutate anything. Canary/rollback procedure
# (docs/CANARY.md) stays the authoritative promotion path.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="--check"; CONFIRM=0
usage(){ echo "usage: $0 [--check|--apply] [--confirm]" >&2; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check) MODE="--check";;
    --apply) MODE="--apply";;
    --confirm) CONFIRM=1;;
    -h|--help) usage; exit 0;;
    *) usage; exit 2;;
  esac
  shift
done

CHECK_JSON="$(node "$SCRIPT_DIR/check-update.mjs")"; CHECK_STATUS=$? || true
echo "$CHECK_JSON"

if [[ "$MODE" == "--check" ]]; then
  exit "$CHECK_STATUS"
fi

[[ "$CHECK_STATUS" == "3" ]] || { echo "no update to apply (status $CHECK_STATUS)" >&2; exit 0; }
if [[ "${COMMANDER_AUTO_UPDATE:-0}" != "1" && "$CONFIRM" != "1" ]]; then
  echo "auto-update disabled: set COMMANDER_AUTO_UPDATE=1 or pass --confirm" >&2
  exit 1
fi

command -v gh >/dev/null || { echo "gh is required to download private release assets" >&2; exit 1; }
TARBALL_URL="$(echo "$CHECK_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).assets.tarball.url))')"
SIDECAR_URL="$(echo "$CHECK_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).assets.sidecar.url))')"
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
gh api "$TARBALL_URL" > "$STAGE/release.tar.gz"
gh api "$SIDECAR_URL" > "$STAGE/release.tar.gz.sha256"
EXPECTED="$(awk '{print $1}' "$STAGE/release.tar.gz.sha256")"
[[ "$EXPECTED" =~ ^[0-9a-fA-F]{64}$ ]] || { echo "invalid sidecar digest" >&2; exit 1; }
ACTUAL="$(sha256sum "$STAGE/release.tar.gz" | awk '{print $1}')"
[[ "${ACTUAL,,}" == "${EXPECTED,,}" ]] || { echo "downloaded artifact sha256 mismatch" >&2; exit 1; }

exec "$SCRIPT_DIR/install-artifact.sh" \
  --artifact="$STAGE/release.tar.gz" \
  --sha256="$EXPECTED" \
  --require-native --apply --activate
