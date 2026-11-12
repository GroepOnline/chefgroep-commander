#!/usr/bin/env bash
set -euo pipefail
OUTPUT=""; MODE="full"; INCLUDE_SECRETS=0; ALLOW_RUNNING=0
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
STATE_ROOT="${XDG_STATE_HOME:-$HOME/.local/state}/chefgroep-commander"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
usage(){ echo "usage: $0 --output=FILE [--mode=config|full] [--include-secrets] [--allow-running]" >&2; }
while [[ $# -gt 0 ]]; do case "$1" in --output=*) OUTPUT="${1#*=}";; --mode=*) MODE="${1#*=}";; --include-secrets) INCLUDE_SECRETS=1;; --allow-running) ALLOW_RUNNING=1;; -h|--help) usage; exit 0;; *) usage; exit 2;; esac; shift; done
[[ -n "$OUTPUT" && ( "$MODE" == config || "$MODE" == full ) ]] || { usage; exit 2; }
if [[ "$MODE" == full && $ALLOW_RUNNING -ne 1 ]] && systemctl --user is-active --quiet chefgroep-commander.service 2>/dev/null; then
  echo "refusing full state export while chefgroep-commander.service is active" >&2; exit 1
fi
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/config" "$STAGE/state"
[[ ! -d "$CONFIG_ROOT" ]] || cp -a "$CONFIG_ROOT/." "$STAGE/config/"
if [[ "$MODE" == full && -d "$STATE_ROOT" ]]; then cp -a "$STATE_ROOT/." "$STAGE/state/"; fi
if (( INCLUDE_SECRETS == 0 )); then
  # Match basenames with -iname and the secret-file tree with -path: the ingress
  # installer stores openai-tunnel-id/openai-tunnel-api-key/commander-gateway-bearer
  # under config/secrets/, and config/env can carry COMMANDER_MCP_TOKEN. None of
  # those names matched the previous *.key/*.pem/*token*/*secret* filter.
  # The name patterns are deliberately broad: a false positive only drops
  # non-secret state, while a false negative leaks a secret into the bundle.
  find "$STAGE/config" "$STAGE/state" -type f \( \
    -path "$STAGE/config/secrets/*" -o -path "$STAGE/state/secrets/*" \
    -o -iname '*token*' -o -iname '*secret*' -o -iname '*bearer*' \
    -o -iname '*credential*' -o -iname '*.key' -o -iname '*-key' -o -iname '*_key' -o -iname '*.pem' \
    -o -iname '*tunnel-id*' -o -iname 'env' -o -iname 'env.*' -o -iname '.env' -o -iname '.env.*' \
    \) -delete
  find "$STAGE/config" "$STAGE/state" -depth -type d -iname 'secrets' -empty -delete
fi
DEVICE_ID="$(awk -F= '$1=="COMMANDER_DEVICE_ID"{sub(/^[^=]*=/,"");print;exit}' "$CONFIG_ROOT/env" 2>/dev/null || true)"
CURRENT_SHA="$(basename "$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || echo none)")"
HOST="$(hostname)"
cat > "$STAGE/state-manifest.json" <<JSON
{
  "schema_version": 1,
  "product": "chefgroep-commander-state",
  "source_host": "$HOST",
  "source_device_id": "$DEVICE_ID",
  "source_release_sha": "$CURRENT_SHA",
  "mode": "$MODE",
  "includes_secrets": $([[ $INCLUDE_SECRETS -eq 1 ]] && echo true || echo false)
}
JSON
(cd "$STAGE" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
mkdir -p "$(dirname "$OUTPUT")"
tar -C "$STAGE" -czf "$OUTPUT" .; chmod 0600 "$OUTPUT"
HASH="$(sha256sum "$OUTPUT" | awk '{print $1}')"
printf '%s  %s\n' "$HASH" "$(basename "$OUTPUT")" > "$OUTPUT.sha256"; chmod 0600 "$OUTPUT.sha256"
printf 'state_bundle=%s\nsha256=%s\nmode=%s\nincludes_secrets=%s\nsource_device_id=%s\n' "$OUTPUT" "$HASH" "$MODE" "$INCLUDE_SECRETS" "$DEVICE_ID"
