#!/usr/bin/env bash
set -euo pipefail
ARTIFACT=""; EXPECTED_HASH=""; EXPECTED_SHA=""; APPLY=0; ACTIVATE=0; START_MODE="none"; REQUIRE_NATIVE=0
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$UNIT_INSTALL_ROOT}"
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
if tar -tvzf "$ARTIFACT" | awk 'BEGIN{bad=0} /^[^-d]/ {bad=1} END{exit bad?0:1}'; then
  echo "unsafe artifact member: only regular files and directories are allowed" >&2; exit 1
fi
STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
tar -xzf "$ARTIFACT" -C "$STAGE"
if find "$STAGE" ! -type f ! -type d -print -quit | grep -q .; then
  echo "unsafe extracted member: only regular files and directories are allowed" >&2; exit 1
fi
[[ -f "$STAGE/release-manifest.json" && ! -L "$STAGE/release-manifest.json" && -f "$STAGE/SHA256SUMS" && ! -L "$STAGE/SHA256SUMS" ]] || { echo "release manifest missing" >&2; exit 1; }
(cd "$STAGE" && sha256sum -c SHA256SUMS >/dev/null)

canonical_path() {
  node -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' "$1"
}
assert_unit_install_root() {
  local expected actual
  expected="$(canonical_path "$UNIT_INSTALL_ROOT")"
  actual="$(canonical_path "$INSTALL_ROOT")"
  if [[ "$actual" != "$expected" ]]; then
    echo "COMMANDER_INSTALL_ROOT=$INSTALL_ROOT diverges from unit path $UNIT_INSTALL_ROOT; refusing to write a binary the unit will not exec" >&2
    exit 1
  fi
}

SCHEMA=""; SHA=""; NATIVE_TARGET=""; COMMANDERD_PATH=""; COMMANDERD_HASH=""; GLIBC_REQUIRED=""; NATIVE_BUILD_IMAGE=""; NATIVE_BUILD_BACKEND=""; NATIVE_ZIG_VERSION=""; NATIVE_CARGO_ZIGBUILD_VERSION=""; NATIVE_ZIG_TARGET=""; PROFILE=""
while IFS= read -r line; do
  [[ "$line" == *=* ]] || continue
  case "${line%%=*}" in
    schema_version) SCHEMA="${line#schema_version=}";;
    git_sha) SHA="${line#git_sha=}";;
    native_target) NATIVE_TARGET="${line#native_target=}";;
    commanderd_path) COMMANDERD_PATH="${line#commanderd_path=}";;
    commanderd_sha256) COMMANDERD_HASH="${line#commanderd_sha256=}";;
    linux_glibc_required) GLIBC_REQUIRED="${line#linux_glibc_required=}";;
    native_build_image) NATIVE_BUILD_IMAGE="${line#native_build_image=}";;
    native_build_backend) NATIVE_BUILD_BACKEND="${line#native_build_backend=}";;
    native_zig_version) NATIVE_ZIG_VERSION="${line#native_zig_version=}";;
    native_cargo_zigbuild_version) NATIVE_CARGO_ZIGBUILD_VERSION="${line#native_cargo_zigbuild_version=}";;
    native_zig_target) NATIVE_ZIG_TARGET="${line#native_zig_target=}";;
    profile) PROFILE="${line#profile=}";;
  esac
done < <(node "$SCRIPT_DIR/read-release-manifest.mjs" "$STAGE/release-manifest.json")
[[ -n "$SCHEMA" && -n "$PROFILE" ]] || { echo "release manifest invalid" >&2; exit 1; }
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "release git sha invalid" >&2; exit 1; }
[[ -z "$EXPECTED_SHA" || "$SHA" == "$EXPECTED_SHA" ]] || { echo "release git sha mismatch" >&2; exit 1; }

PROFILE=source
if [[ "$SCHEMA" == 2 ]]; then
  PROFILE=native
  [[ "$COMMANDERD_PATH" == "bin/commanderd" && "$COMMANDERD_HASH" =~ ^[0-9a-f]{64}$ ]] || { echo "native manifest invalid" >&2; exit 1; }
  [[ -f "$STAGE/$COMMANDERD_PATH" && ! -L "$STAGE/$COMMANDERD_PATH" && -x "$STAGE/$COMMANDERD_PATH" ]] || { echo "native commanderd binary missing or not a regular executable file" >&2; exit 1; }
  ACTUAL_COMMANDERD_HASH="$(sha256sum "$STAGE/$COMMANDERD_PATH" | awk '{print $1}')"
  [[ "$ACTUAL_COMMANDERD_HASH" == "$COMMANDERD_HASH" ]] || { echo "native commanderd sha256 mismatch" >&2; exit 1; }
  case "$(uname -s):$(uname -m)" in
    Linux:x86_64) HOST_TARGET=x86_64-unknown-linux-gnu;;
    Linux:aarch64|Linux:arm64) HOST_TARGET=aarch64-unknown-linux-gnu;;
    *) echo "unsupported native host: $(uname -s)/$(uname -m)" >&2; exit 1;;
  esac
  [[ "$NATIVE_TARGET" == "$HOST_TARGET" ]] || { echo "native target mismatch: artifact=$NATIVE_TARGET host=$HOST_TARGET" >&2; exit 1; }
  if (( REQUIRE_NATIVE == 1 )); then
    [[ "$GLIBC_REQUIRED" =~ ^[0-9]+\.[0-9]+$ ]] || { echo "native artifact lacks glibc compatibility evidence" >&2; exit 1; }
    case "$NATIVE_BUILD_BACKEND" in
      ""|container)
        [[ "$NATIVE_BUILD_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]] || { echo "native artifact lacks pinned build-image provenance" >&2; exit 1; }
        ;;
      zig)
        [[ -z "$NATIVE_BUILD_IMAGE" ]] || { echo "zig native artifact must not claim a container build image" >&2; exit 1; }
        [[ "$NATIVE_ZIG_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "native artifact lacks pinned zig version provenance" >&2; exit 1; }
        [[ "$NATIVE_CARGO_ZIGBUILD_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "native artifact lacks pinned cargo-zigbuild version provenance" >&2; exit 1; }
        [[ "$NATIVE_ZIG_TARGET" == "$NATIVE_TARGET".* && "$NATIVE_ZIG_TARGET" =~ \.[0-9]+\.[0-9]+$ ]] || { echo "native artifact has invalid zig target provenance" >&2; exit 1; }
        ;;
      host)
        echo "host-built native artifact lacks pinned build provenance; rebuild with the pinned container or zig backend" >&2
        exit 1
        ;;
      *) echo "native artifact has unsupported build backend: $NATIVE_BUILD_BACKEND" >&2; exit 1;;
    esac
  fi
  if [[ -n "$GLIBC_REQUIRED" ]]; then
    HOST_GLIBC="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}' || true)"
    [[ "$HOST_GLIBC" =~ ^[0-9]+\.[0-9]+$ ]] || { echo "unable to determine host glibc version" >&2; exit 1; }
    HIGHEST_GLIBC="$(printf '%s\n%s\n' "$GLIBC_REQUIRED" "$HOST_GLIBC" | sort -Vu | tail -1)"
    [[ "$HIGHEST_GLIBC" == "$HOST_GLIBC" ]] || { echo "native glibc requirement exceeds host compatibility" >&2; exit 1; }
  fi
  set +e
  COMMANDERD_SMOKE_OUTPUT="$("$STAGE/$COMMANDERD_PATH" 2>&1)"
  COMMANDERD_SMOKE_STATUS=$?
  set -e
  [[ $COMMANDERD_SMOKE_STATUS -eq 2 && "$COMMANDERD_SMOKE_OUTPUT" == *"usage: commanderd"* ]] || {
    echo "native commanderd startup probe failed" >&2
    exit 1
  }
fi
(( REQUIRE_NATIVE == 0 || SCHEMA == 2 )) || { echo "native artifact required for cutover" >&2; exit 1; }
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
(( NODE_MAJOR >= 22 )) || { echo "node>=22 required (got $NODE_MAJOR)" >&2; exit 1; }
printf 'verified_sha=%s\nartifact_sha256=%s\nprofile=%s\nnative_target=%s\nlinux_glibc_required=%s\nnative_build_backend=%s\napply=%s\nactivate=%s\nstart_mode=%s\n' "$SHA" "$ACTUAL_HASH" "$PROFILE" "$NATIVE_TARGET" "$GLIBC_REQUIRED" "${NATIVE_BUILD_BACKEND:-container}" "$APPLY" "$ACTIVATE" "$START_MODE"
(( APPLY == 1 )) || { echo "dry-run verified; pass --apply to stage"; exit 0; }
assert_unit_install_root

normalize_release_modes() {
  local root="$1"
  chmod -R u+rwX,go-rwx "$root"
  [[ "$PROFILE" != native ]] || chmod 0755 "$root/bin/commanderd"
}
release_tree_metadata() {
  local root="$1" path
  (
    cd "$root"
    printf '.\0'
    stat -c '%f\0' .
    while IFS= read -r -d '' path; do
      printf '%s\0' "$path"
      stat -c '%f\0' -- "$path"
    done < <(find . -mindepth 1 -printf '%P\0' | sort -z)
  )
}

normalize_release_modes "$STAGE"
mkdir -p "$INSTALL_ROOT/releases" "$CONFIG_ROOT" "$UNIT_ROOT"
RELEASE="$INSTALL_ROOT/releases/$SHA"
verify_release_reuse() {
  local release="$1" staged_hash
  [[ -d "$release" ]] || { echo "concurrent release creation left no reusable tree for $SHA" >&2; return 1; }
  if [[ "$PROFILE" == native && ! -x "$release/bin/commanderd" ]]; then
    echo "release $SHA exists without native binary; remove $release before native install" >&2
    return 1
  fi
  if [[ "$PROFILE" == native ]]; then
    [[ -f "$release/bin/commanderd" && ! -L "$release/bin/commanderd" ]] || {
      echo "release $SHA staged commanderd is not a regular file; remove $release before native install" >&2
      return 1
    }
    staged_hash="$(sha256sum "$release/bin/commanderd" | awk '{print $1}')"
    if [[ "$staged_hash" != "$COMMANDERD_HASH" ]]; then
      echo "staged native commanderd sha256 mismatch for $SHA; remove $release or use a distinct artifact" >&2
      return 1
    fi
  fi
  if [[ "$PROFILE" == source && -x "$release/bin/commanderd" ]]; then
    echo "release $SHA exists with native binary; remove $release before source install" >&2
    return 1
  fi
  if find "$release" ! -type f ! -type d -print -quit | grep -q .; then
    echo "release tree contains non-regular member for $SHA; remove $release before reuse" >&2
    return 1
  fi
  if find "$release" -type f -links +1 -print -quit | grep -q .; then
    echo "release tree contains hardlinked file for $SHA; remove $release before reuse" >&2
    return 1
  fi
  if ! cmp -s <(release_tree_metadata "$STAGE") <(release_tree_metadata "$release"); then
    echo "release tree permissions differ for $SHA; remove $release before reuse" >&2
    return 1
  fi
  if ! diff -qr -- "$STAGE" "$release" >/dev/null; then
    echo "staged release tree differs for $SHA; remove $release or use the identical immutable artifact" >&2
    return 1
  fi
}
if [[ -d "$RELEASE" ]]; then
  verify_release_reuse "$RELEASE"
else
  TMP_RELEASE="$INSTALL_ROOT/releases/.${SHA}.tmp.$$"
  mkdir -p "$TMP_RELEASE"
  cp -a "$STAGE/." "$TMP_RELEASE/"
  chmod -R u+rwX,go-rwx "$TMP_RELEASE"
  [[ "$PROFILE" != native ]] || chmod 0755 "$TMP_RELEASE/bin/commanderd"
  if ! mv -T -n "$TMP_RELEASE" "$RELEASE"; then
    if [[ ! -d "$RELEASE" || ! -e "$TMP_RELEASE" ]]; then
      rm -rf "$TMP_RELEASE"
      echo "failed to stage immutable release $SHA" >&2
      exit 1
    fi
  fi
  if [[ -e "$TMP_RELEASE" ]]; then
    rm -rf "$TMP_RELEASE"
    verify_release_reuse "$RELEASE"
  fi
fi
# CHE-200 inventory identity: the tarball digest is not derivable from the extracted tree, so
# record it next to the release (never inside it, the tree must stay byte-identical for reuse).
ARTIFACT_DIGEST_FILE="$INSTALL_ROOT/releases/$SHA.artifact.sha256"
if [[ -e "$ARTIFACT_DIGEST_FILE" ]]; then
  [[ -f "$ARTIFACT_DIGEST_FILE" && ! -L "$ARTIFACT_DIGEST_FILE" ]] || { echo "artifact digest record for $SHA is not a regular file" >&2; exit 1; }
  RECORDED_HASH="$(head -n1 "$ARTIFACT_DIGEST_FILE" | awk '{print tolower($1)}')"
  if [[ "$RECORDED_HASH" != "${ACTUAL_HASH,,}" ]]; then
    echo "artifact digest ${ACTUAL_HASH,,} differs from recorded $RECORDED_HASH for staged release $SHA; use the identical immutable artifact or remove the release" >&2
    exit 1
  fi
else
  TMP_DIGEST_FILE="$ARTIFACT_DIGEST_FILE.tmp.$$"
  ( umask 077; printf '%s\n' "${ACTUAL_HASH,,}" > "$TMP_DIGEST_FILE" )
  mv -T -n "$TMP_DIGEST_FILE" "$ARTIFACT_DIGEST_FILE" || true
  if [[ -e "$TMP_DIGEST_FILE" ]]; then
    rm -f "$TMP_DIGEST_FILE"
    RECORDED_HASH="$(head -n1 "$ARTIFACT_DIGEST_FILE" 2>/dev/null | awk '{print tolower($1)}')"
    [[ "$RECORDED_HASH" == "${ACTUAL_HASH,,}" ]] || { echo "concurrent artifact digest record for $SHA differs; use the identical immutable artifact" >&2; exit 1; }
  fi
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

node "$STAGE/deploy/linux/ensure-runtime-env.mjs" "$CONFIG_ROOT/env" "$HOME/.local/state/chefgroep-commander/jobs"

set_native_config() {
  local mode="$1" file="$CONFIG_ROOT/env" value="$INSTALL_ROOT/current/bin/commanderd"
  node "$SCRIPT_DIR/rewrite-commander-env.mjs" "$file" "$mode" "$value"
}

restore_current() {
  local previous="$1"
  if [[ -n "$previous" ]]; then
    ln -sfn "$previous" "$INSTALL_ROOT/.current.new"
    mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
  else
    rm -f "$INSTALL_ROOT/current"
  fi
}

if (( ACTIVATE == 1 )); then
  CURRENT="$(readlink -f "$INSTALL_ROOT/current" 2>/dev/null || true)"
  if [[ -n "$CURRENT" && "$CURRENT" != "$RELEASE" ]]; then ln -sfn "$CURRENT" "$INSTALL_ROOT/previous"; fi
  ln -sfn "$RELEASE" "$INSTALL_ROOT/.current.new"; mv -Tf "$INSTALL_ROOT/.current.new" "$INSTALL_ROOT/current"
  set_native_config "$PROFILE" || {
    echo "env rewrite failed after current switch; restoring previous current" >&2
    restore_current "$CURRENT"
    exit 1
  }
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
