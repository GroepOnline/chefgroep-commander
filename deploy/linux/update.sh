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

# Check returns 3 when an update exists and 4 when the answer is unknown.
# A bare assignment would trip `set -e` before we can handle these statuses.
if CHECK_JSON="$(node "$SCRIPT_DIR/check-update.mjs")"; then
  CHECK_STATUS=0
else
  CHECK_STATUS=$?
fi
echo "$CHECK_JSON"

if [[ "$MODE" == "--check" ]]; then
  exit "$CHECK_STATUS"
fi

case "$CHECK_STATUS" in
  3) ;; # verified newer release with a usable artifact
  0) echo "no update to apply" >&2; exit 0 ;;
  4) echo "cannot verify latest release; refusing update" >&2; exit 4 ;;
  *) echo "update check failed (status $CHECK_STATUS)" >&2; exit "$CHECK_STATUS" ;;
esac
if [[ "${COMMANDER_AUTO_UPDATE:-0}" != "1" && "$CONFIRM" != "1" ]]; then
  echo "auto-update disabled: set COMMANDER_AUTO_UPDATE=1 or pass --confirm" >&2
  exit 1
fi

command -v gh >/dev/null || { echo "gh is required to download private release assets" >&2; exit 1; }
# Download actual authenticated release bytes, not GitHub's asset metadata JSON.
# Pin the exact release and asset names returned by the earlier authenticated check.
LATEST_TAG="$(printf '%s' "$CHECK_JSON" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));if(!/^v\d+\.\d+\.\d+$/.test(j.latest_tag))process.exit(2);process.stdout.write(j.latest_tag)')"
TARBALL_NAME="$(printf '%s' "$CHECK_JSON" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(j.assets.tarball.name)')"
SIDECAR_NAME="$(printf '%s' "$CHECK_JSON" | node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));process.stdout.write(j.assets.sidecar.name)')"
for asset_name in "$TARBALL_NAME" "$SIDECAR_NAME"; do
  [[ "$asset_name" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid release asset name" >&2; exit 1; }
done
[[ "$TARBALL_NAME" == *.tar.gz && "$SIDECAR_NAME" == "$TARBALL_NAME.sha256" ]] || { echo "release asset pair mismatch" >&2; exit 1; }
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
gh release download "$LATEST_TAG" -R GroepOnline/chefgroep-commander -p "$TARBALL_NAME" -O "$STAGE/release.tar.gz"
gh release download "$LATEST_TAG" -R GroepOnline/chefgroep-commander -p "$SIDECAR_NAME" -O "$STAGE/release.tar.gz.sha256"
EXPECTED="$(awk '{print $1}' "$STAGE/release.tar.gz.sha256")"
[[ "$EXPECTED" =~ ^[0-9a-fA-F]{64}$ ]] || { echo "invalid sidecar digest" >&2; exit 1; }
ACTUAL="$(sha256sum "$STAGE/release.tar.gz" | awk '{print $1}')"
[[ "${ACTUAL,,}" == "${EXPECTED,,}" ]] || { echo "downloaded artifact sha256 mismatch" >&2; exit 1; }
gh attestation verify "$STAGE/release.tar.gz" \
  --repo GroepOnline/chefgroep-commander \
  --signer-workflow GroepOnline/chefgroep-commander/.github/workflows/release-artifact.yml \
  --cert-oidc-issuer https://token.actions.githubusercontent.com/groepteam \
  >/dev/null 2>&1 || { echo "downloaded artifact attestation verification failed" >&2; exit 1; }

"$SCRIPT_DIR/install-artifact.sh" \
  --artifact="$STAGE/release.tar.gz" \
  --sha256="$EXPECTED" \
  --require-native --apply --activate
