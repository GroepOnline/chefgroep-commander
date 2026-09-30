#!/usr/bin/env bash
set -euo pipefail

# Install the optional OpenAI Secure MCP Tunnel adapter. This does not enable
# or start either Commander unit: an operator must make that cutover explicit.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
UNIT_INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
UNIT_CONFIG_HOME="$HOME/.config"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$UNIT_INSTALL_ROOT}"
XDG_CONFIG="${XDG_CONFIG_HOME:-$UNIT_CONFIG_HOME}"
CONFIG_ROOT="$XDG_CONFIG/chefgroep-commander"
UNIT_ROOT="$XDG_CONFIG/systemd/user"
LIBEXEC="$INSTALL_ROOT/libexec"
CONFIG="$CONFIG_ROOT/ingress-openai.json"
SECRETS_DIR="$CONFIG_ROOT/secrets"
UNIT_SOURCE="$ROOT/deploy/linux/chefgroep-commander-ingress-openai.service"
UNIT_TARGET="$UNIT_ROOT/chefgroep-commander-ingress-openai.service"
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

[[ -f "$ROOT/packages/ingress-openai-tunnel/src/install-pinned.mjs" ]] || {
  echo "installer release is incomplete: missing pinned runtime installer" >&2
  exit 1
}
[[ -f "$ROOT/deploy/linux/chefgroep-commander-ingress-openai.service" ]] || {
  echo "installer release is incomplete: missing ingress unit" >&2
  exit 1
}

# The shipped unit intentionally uses these fixed XDG paths. Refuse alternate
# roots instead of creating a binary/config the unit cannot subsequently read.
[[ "$INSTALL_ROOT" == "$UNIT_INSTALL_ROOT" ]] || {
  echo "COMMANDER_INSTALL_ROOT is unsupported by the shipped ingress unit" >&2
  exit 1
}
[[ "$XDG_CONFIG" == "$UNIT_CONFIG_HOME" ]] || {
  echo "XDG_CONFIG_HOME is unsupported by the shipped ingress unit" >&2
  exit 1
}

if [[ $APPLY -eq 0 ]]; then
  cat <<EOF
dry-run: would download the exact tunnel-client-runtime pin, verify the ZIP,
extract it to $LIBEXEC/tunnel-client-runtime, install the optional user unit,
and create $CONFIG if absent. It would not enable or start a service.
EOF
  exit 0
fi

command -v unzip >/dev/null || { echo "unzip is required to extract the pinned runtime" >&2; exit 1; }
TARGET_BIN="$LIBEXEC/tunnel-client-runtime"
SECRET_FILES=(
  "$SECRETS_DIR/openai-tunnel-id"
  "$SECRETS_DIR/openai-tunnel-api-key"
  "$SECRETS_DIR/commander-gateway-bearer"
)

validate_secret_file() {
  local file="$1"
  [[ -f "$file" && ! -L "$file" ]] || {
    echo "existing ingress secret is not a regular file; refusing to overwrite operator state" >&2
    return 1
  }
  [[ "$(stat -c %a "$file")" == "600" ]] || {
    echo "existing ingress secret has unsafe permissions; refusing to use operator state" >&2
    return 1
  }
}

for SECRET_FILE in "${SECRET_FILES[@]}"; do
  if [[ -e "$SECRET_FILE" || -L "$SECRET_FILE" ]]; then
    validate_secret_file "$SECRET_FILE"
  fi
done

# Unit state is operator-owned too. Reuse an identical shipped unit, but fail
# closed before publishing config/runtime when an existing unit differs.
REUSE_UNIT=0
if [[ -e "$UNIT_TARGET" || -L "$UNIT_TARGET" ]]; then
  [[ -f "$UNIT_TARGET" && ! -L "$UNIT_TARGET" ]] || {
    echo "existing ingress unit is not a regular file; refusing to overwrite operator state" >&2
    exit 1
  }
  cmp -s "$UNIT_SOURCE" "$UNIT_TARGET" || {
    echo "existing ingress unit differs; refusing to overwrite operator state" >&2
    exit 1
  }
  REUSE_UNIT=1
fi

CONFIG_EXISTS=0; [[ -e "$CONFIG" ]] && CONFIG_EXISTS=1
BIN_EXISTS=0; [[ -e "$TARGET_BIN" ]] && BIN_EXISTS=1
REUSE_PUBLISHED=0
if [[ $CONFIG_EXISTS -eq 1 && $BIN_EXISTS -eq 1 ]]; then
  node - "$CONFIG" "$TARGET_BIN" <<'NODE'
const fs = require('node:fs');
const [configPath, binaryPath] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const adapter = config?.adapters?.find((item) => item?.id === 'chatgpt-secure-mcp');
if (!adapter || adapter.type !== 'openai-secure-mcp-tunnel' || adapter.binary_path !== binaryPath ||
    !/^[0-9a-f]{64}$/.test(adapter.binary_sha256 || '')) process.exit(1);
NODE
  ACTUAL_SHA="$(sha256sum "$TARGET_BIN" | awk '{print $1}')"
  CONFIG_SHA="$(node -e 'const c=require(process.argv[1]); const a=c.adapters.find(x=>x.id==="chatgpt-secure-mcp"); process.stdout.write(a.binary_sha256)' "$CONFIG")"
  [[ "$ACTUAL_SHA" == "$CONFIG_SHA" ]] || { echo "published ingress binary checksum does not match config" >&2; exit 1; }
  REUSE_PUBLISHED=1
elif [[ $CONFIG_EXISTS -eq 1 || $BIN_EXISTS -eq 1 ]]; then
  echo "incomplete existing ingress install; refusing to overwrite operator state" >&2
  exit 1
fi

mkdir -p "$LIBEXEC" "$CONFIG_ROOT" "$UNIT_ROOT" "$SECRETS_DIR"
chmod 0700 "$LIBEXEC" "$SECRETS_DIR"

ensure_secret_placeholder() {
  local file="$1" staged
  if [[ -e "$file" || -L "$file" ]]; then
    validate_secret_file "$file"
    return
  fi
  staged="$(mktemp "$SECRETS_DIR/.${file##*/}.XXXXXX")"
  chmod 0600 "$staged"
  if ! ln "$staged" "$file"; then
    rm -f "$staged"
    validate_secret_file "$file"
    return
  fi
  rm -f "$staged"
}

if [[ $REUSE_PUBLISHED -eq 0 ]]; then
  PLAN="$(node "$ROOT/packages/ingress-openai-tunnel/src/install-pinned.mjs" --apply)"
  ARCHIVE="$(node -e 'const p=JSON.parse(process.argv[1]); if (!p.applied || typeof p.archive !== "string") process.exit(1); process.stdout.write(p.archive)' "$PLAN")"
  ARTIFACT_NAME="$(node -e 'const p=JSON.parse(process.argv[1]); const n=p.artifact?.name; if (typeof n !== "string" || !n.endsWith(".zip")) process.exit(1); process.stdout.write(n)' "$PLAN")"
  [[ -f "$ARCHIVE" ]] || { echo "pinned runtime archive was not created" >&2; exit 1; }

  RUNTIME_BASE="${ARTIFACT_NAME%.zip}"
  EXPECTED_MEMBERS=(
    "tunnel-client-runtime"
    "LICENSE"
    "NOTICE"
    "${RUNTIME_BASE}-licenses.txt"
    "${RUNTIME_BASE}.spdx.json"
  )
  mapfile -t MEMBERS < <(unzip -Z1 "$ARCHIVE")
  [[ ${#MEMBERS[@]} -eq ${#EXPECTED_MEMBERS[@]} ]] || {
    echo "pinned runtime archive has unexpected member count" >&2
    exit 1
  }
  for member in "${MEMBERS[@]}"; do
    [[ -n "$member" && "$member" != .* && "$member" != */* ]] || {
      echo "pinned runtime archive contains an unsafe member" >&2
      exit 1
    }
  done
  mapfile -t MEMBERS_SORTED < <(printf '%s\n' "${MEMBERS[@]}" | LC_ALL=C sort)
  mapfile -t EXPECTED_SORTED < <(printf '%s\n' "${EXPECTED_MEMBERS[@]}" | LC_ALL=C sort)
  [[ "${MEMBERS_SORTED[*]}" == "${EXPECTED_SORTED[*]}" ]] || {
    echo "pinned runtime archive members do not match the release contract" >&2
    exit 1
  }

  STAGE="$(mktemp -d)"
  STAGED_BIN="$LIBEXEC/.tunnel-client-runtime.$$"
  CONFIG_CREATED=0
  trap 'rm -rf "$STAGE"; rm -f "$STAGED_BIN"; if [[ "$CONFIG_CREATED" == 1 ]]; then rm -f "$CONFIG"; fi' EXIT
  unzip -qq "$ARCHIVE" -d "$STAGE"
  for member in "${EXPECTED_MEMBERS[@]}"; do
    [[ -f "$STAGE/$member" && ! -L "$STAGE/$member" ]] || {
      echo "pinned runtime archive did not extract the expected regular files" >&2
      exit 1
    }
  done
  BIN="$STAGE/tunnel-client-runtime"
  BIN_SHA="$(sha256sum "$BIN" | awk '{print $1}')"
  install -m 0700 "$BIN" "$STAGED_BIN"

  # A hard link provides no-replace publication: an existing operator config is
  # never clobbered between the earlier existence check and this write.
  node - "$CONFIG" "$TARGET_BIN" "$BIN_SHA" "$SECRETS_DIR" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const [config, binaryPath, binarySha256, secretsDir] = process.argv.slice(2);
const value = {
  adapters: [{
    id: 'chatgpt-secure-mcp', type: 'openai-secure-mcp-tunnel', enabled: true,
    mcp_url: 'http://127.0.0.1:18791/mcp', binary_path: binaryPath,
    binary_sha256: binarySha256, health_listen_addr: '127.0.0.1:18792', supervision: 'auto',
    secrets: {
      tunnel_id_file: path.join(secretsDir, 'openai-tunnel-id'),
      api_key_file: path.join(secretsDir, 'openai-tunnel-api-key'),
      gateway_bearer_file: path.join(secretsDir, 'commander-gateway-bearer'),
    },
  }],
};
const temporary = path.join(path.dirname(config), `.ingress-openai.${process.pid}.${Date.now()}`);
try {
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  fs.linkSync(temporary, config);
} finally {
  fs.rmSync(temporary, { force: true });
}
NODE
  CONFIG_CREATED=1
  ln "$STAGED_BIN" "$TARGET_BIN"
  CONFIG_CREATED=0
fi
for SECRET_FILE in "${SECRET_FILES[@]}"; do
  ensure_secret_placeholder "$SECRET_FILE"
done
if [[ $REUSE_UNIT -eq 0 ]]; then
  STAGED_UNIT="$UNIT_ROOT/.chefgroep-commander-ingress-openai.service.$$"
  install -m 0644 "$UNIT_SOURCE" "$STAGED_UNIT"
  if ! ln "$STAGED_UNIT" "$UNIT_TARGET"; then
    rm -f "$STAGED_UNIT"
    echo "ingress unit appeared during publication; refusing to overwrite operator state" >&2
    exit 1
  fi
  rm -f "$STAGED_UNIT"
fi
systemctl --user daemon-reload

cat <<EOF
installed_optional_ingress=true
config=$CONFIG
unit=chefgroep-commander-ingress-openai.service
next=write tunnel id, restricted Tunnels Read+Use key, and gateway bearer to the three pre-created 0600 secret files; then explicitly enable/start the ingress unit on an approved fleet host
EOF
