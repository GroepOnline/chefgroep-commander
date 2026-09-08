#!/usr/bin/env bash
set -euo pipefail

# Install the optional OpenAI Secure MCP Tunnel adapter. This does not enable
# or start either Commander unit: an operator must make that cutover explicit.
ROOT="$(git rev-parse --show-toplevel)"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$HOME/.local/share/chefgroep-commander}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
UNIT_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
LIBEXEC="$INSTALL_ROOT/libexec"
CONFIG="$CONFIG_ROOT/ingress-openai.json"
SECRETS_DIR="$CONFIG_ROOT/secrets"
APPLY=0

usage() {
  echo "usage: $0 [--apply]" >&2
  echo "  --apply  download the exact pinned runtime, install the optional unit, and create an unenabled ingress config" >&2
}

if [[ "${1:-}" == "--apply" ]]; then
  APPLY=1
  shift
elif [[ $# -gt 0 ]]; then
  usage
  exit 2
fi

[[ $# -eq 0 ]] || { usage; exit 2; }

if [[ $APPLY -eq 0 ]]; then
  cat <<EOF
dry-run: would download the exact tunnel-client-runtime pin, verify the ZIP,
extract it to $LIBEXEC/tunnel-client-runtime, install the optional user unit,
and create $CONFIG if absent. It would not enable or start a service.
EOF
  exit 0
fi

command -v unzip >/dev/null || { echo "unzip is required to extract the pinned runtime" >&2; exit 1; }
[[ ! -e "$CONFIG" ]] || { echo "refusing to overwrite existing ingress config: $CONFIG" >&2; exit 1; }

mkdir -p "$LIBEXEC" "$CONFIG_ROOT" "$UNIT_ROOT" "$SECRETS_DIR"
chmod 0700 "$LIBEXEC" "$SECRETS_DIR"

PLAN="$(node "$ROOT/packages/ingress-openai-tunnel/src/install-pinned.mjs" --apply)"
ARCHIVE="$(node -e 'const p=JSON.parse(process.argv[1]); if (!p.applied || typeof p.archive !== "string") process.exit(1); process.stdout.write(p.archive)' "$PLAN")"
[[ -f "$ARCHIVE" ]] || { echo "pinned runtime archive was not created" >&2; exit 1; }

mapfile -t MEMBERS < <(unzip -Z1 "$ARCHIVE")
[[ ${#MEMBERS[@]} -eq 1 && "${MEMBERS[0]}" != */* && "${MEMBERS[0]}" != .* ]] || {
  echo "pinned runtime archive must contain one top-level executable" >&2
  exit 1
}

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
unzip -qq "$ARCHIVE" -d "$STAGE"
BIN="$STAGE/${MEMBERS[0]}"
[[ -f "$BIN" && ! -L "$BIN" ]] || { echo "pinned runtime archive did not contain a regular file" >&2; exit 1; }
BIN_SHA="$(sha256sum "$BIN" | awk '{print $1}')"
install -m 0700 "$BIN" "$LIBEXEC/tunnel-client-runtime"

cat >"$CONFIG" <<EOF
{
  "adapters": [
    {
      "id": "chatgpt-secure-mcp",
      "type": "openai-secure-mcp-tunnel",
      "enabled": true,
      "mcp_url": "http://127.0.0.1:18791/mcp",
      "binary_path": "$LIBEXEC/tunnel-client-runtime",
      "binary_sha256": "$BIN_SHA",
      "health_listen_addr": "127.0.0.1:18792",
      "supervision": "auto",
      "secrets": {
        "tunnel_id_file": "$SECRETS_DIR/openai-tunnel-id",
        "api_key_file": "$SECRETS_DIR/openai-tunnel-api-key",
        "gateway_bearer_file": "$SECRETS_DIR/commander-gateway-bearer"
      }
    }
  ]
}
EOF
chmod 0600 "$CONFIG"
install -m 0644 "$ROOT/deploy/linux/chefgroep-commander-ingress-openai.service" \
  "$UNIT_ROOT/chefgroep-commander-ingress-openai.service"
systemctl --user daemon-reload

cat <<EOF
installed_optional_ingress=true
config=$CONFIG
unit=chefgroep-commander-ingress-openai.service
next=write tunnel id, restricted Tunnels Read+Use key, and gateway bearer to the three 0600 secret files; then explicitly enable/start the ingress unit on an approved fleet host
EOF
