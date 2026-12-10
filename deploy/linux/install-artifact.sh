#!/usr/bin/env bash
set -euo pipefail
ARTIFACT=""; EXPECTED_HASH=""; EXPECTED_SHA=""; APPLY=0; ACTIVATE=0; START_MODE="none"; REQUIRE_NATIVE=0; VERIFY_TARGET=""
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=deploy/linux/native-exec.sh
source "$SCRIPT_DIR/native-exec.sh"
UNIT_INSTALL_ROOT="$HOME/.local/share/chefgroep-commander"
INSTALL_ROOT="${COMMANDER_INSTALL_ROOT:-$UNIT_INSTALL_ROOT}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander"
UNIT_ROOT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
usage(){ echo "usage: $0 --artifact=FILE --sha256=HEX [--expected-sha=SHA] [--require-native] [--verify-target=TRIPLE | --apply [--activate] [--start|--restart]]" >&2; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --artifact=*) ARTIFACT="${1#*=}";;
    --sha256=*) EXPECTED_HASH="${1#*=}";;
    --expected-sha=*) EXPECTED_SHA="${1#*=}";;
    --require-native) REQUIRE_NATIVE=1;;
    --verify-target=*) VERIFY_TARGET="${1#*=}";;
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
if [[ -n "$VERIFY_TARGET" ]]; then
  (( APPLY == 0 && ACTIVATE == 0 )) && [[ "$START_MODE" == none ]] || { echo "--verify-target is dry-run only" >&2; exit 2; }
  native_target_arch "$VERIFY_TARGET" >/dev/null || { echo "unsupported --verify-target: $VERIFY_TARGET" >&2; exit 2; }
fi
ACTUAL_HASH="$(sha256sum "$ARTIFACT" | awk '{print $1}')"
[[ "${ACTUAL_HASH,,}" == "${EXPECTED_HASH,,}" ]] || { echo "artifact sha256 mismatch" >&2; exit 1; }
if tar -tzf "$ARTIFACT" | awk 'BEGIN{bad=0} /^\//{bad=1} /(^|\/)\.\.($|\/)/{bad=1} END{exit bad?0:1}'; then
  echo "unsafe artifact path" >&2; exit 1
fi
if tar -tvzf "$ARTIFACT" | awk 'BEGIN{bad=0} /^[^-d]/ {bad=1} END{exit bad?0:1}'; then
  echo "unsafe artifact member: only regular files and directories are allowed" >&2; exit 1
fi
STAGE="$(mktemp -d)"; TMP_RELEASE=""; TMP_DIGEST_FILE=""
cleanup() { rm -rf "$STAGE" "${TMP_RELEASE:-}"; rm -f "${TMP_DIGEST_FILE:-}"; }
trap cleanup EXIT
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
  HOST_ARCH="$(host_native_arch)" || { echo "unsupported native host: $(uname -s)/$(uname -m)" >&2; exit 1; }
  HOST_TARGET="$HOST_ARCH-unknown-linux-gnu"
  EXPECTED_TARGET="${VERIFY_TARGET:-$HOST_TARGET}"
  [[ "$NATIVE_TARGET" == "$EXPECTED_TARGET" ]] || { echo "native target mismatch: artifact=$NATIVE_TARGET host=$EXPECTED_TARGET" >&2; exit 1; }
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
  # A foreign target's glibc floor is enforced at build time; the probe below
  # loads it against the cross sysroot, not this host's libc.
  if [[ -n "$GLIBC_REQUIRED" && "$EXPECTED_TARGET" == "$HOST_TARGET" ]]; then
    HOST_GLIBC="$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{print $2}' || true)"
    [[ "$HOST_GLIBC" =~ ^[0-9]+\.[0-9]+$ ]] || { echo "unable to determine host glibc version" >&2; exit 1; }
    HIGHEST_GLIBC="$(printf '%s\n%s\n' "$GLIBC_REQUIRED" "$HOST_GLIBC" | sort -Vu | tail -1)"
    [[ "$HIGHEST_GLIBC" == "$HOST_GLIBC" ]] || { echo "native glibc requirement exceeds host compatibility" >&2; exit 1; }
  fi
  set +e
  COMMANDERD_SMOKE_OUTPUT="$(native_exec "$NATIVE_TARGET" "$STAGE/$COMMANDERD_PATH" 2>&1)"
  COMMANDERD_SMOKE_STATUS=$?
  set -e
  [[ $COMMANDERD_SMOKE_STATUS -eq 2 && "$COMMANDERD_SMOKE_OUTPUT" == *"usage: commanderd"* ]] || {
    echo "native commanderd startup probe failed" >&2
    exit 1
  }
fi
(( REQUIRE_NATIVE == 0 || SCHEMA == 2 )) || { echo "native artifact required for cutover" >&2; exit 1; }
NODE_MAJOR="$( (env -u FORCE_COLOR node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0) | tr -cd '0-9')"
NODE_MAJOR="${NODE_MAJOR:-0}"
(( NODE_MAJOR >= 22 )) || { echo "node>=22 required (got $NODE_MAJOR)" >&2; exit 1; }
printf 'verified_sha=%s\nartifact_sha256=%s\nprofile=%s\nnative_target=%s\nlinux_glibc_required=%s\nnative_build_backend=%s\napply=%s\nactivate=%s\nstart_mode=%s\n' "$SHA" "$ACTUAL_HASH" "$PROFILE" "$NATIVE_TARGET" "$GLIBC_REQUIRED" "${NATIVE_BUILD_BACKEND:-container}" "$APPLY" "$ACTIVATE" "$START_MODE"
# shellcheck source=deploy/linux/service-scope.sh
source "$SCRIPT_DIR/service-scope.sh"
read_commander_service_scope "$INSTALL_ROOT"
printf 'service_scope=%s\ncurrent_kind=%s\nactivate_allowed=%s\nuser_start_allowed=%s\n' \
  "$SCOPE" "$CURRENT_KIND" "$ACTIVATE_ALLOWED" "$USER_START_ALLOWED"
if [[ "$START_MODE" != none && "$USER_START_ALLOWED" != yes ]]; then
  echo "refusing ${START_MODE}: chefgroep-commander.service scope=${SCOPE}; systemctl --user would not control the running unit" >&2
  exit 1
fi
if (( ACTIVATE == 1 )) && [[ "$ACTIVATE_ALLOWED" != yes ]]; then
  echo "refusing activate: current_kind=${CURRENT_KIND} scope=${SCOPE}; directory current is the live tree, not a release symlink" >&2
  exit 1
fi
(( APPLY == 1 )) || { echo "dry-run verified; pass --apply to stage"; exit 0; }
assert_unit_install_root

normalize_release_modes() {
  local root="$1"
  chmod -R u+rwX,go-rwx "$root"
  [[ "$PROFILE" != native ]] || chmod 0755 "$root/bin/commanderd"
}
release_tree_metadata() {
  local root="$1"
  (
    cd "$root" || exit 1
    # One sorted walk with no per-file process: a per-file stat loop over a
    # production node_modules outran the node-tests timeout. Each NUL record
    # binds path, file type and permission bits, so names with newlines or
    # swapped modes cannot compare equal.
    find . -printf '%P\t%y%m\0' | LC_ALL=C sort -z
  )
}

normalize_release_modes "$STAGE"
mkdir -p "$INSTALL_ROOT/releases" "$CONFIG_ROOT" "$UNIT_ROOT"
RELEASE="$INSTALL_ROOT/releases/$SHA"
verify_release_reuse() {
  local release="$1" staged_hash metadata_dir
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
  metadata_dir="$(mktemp -d)" || return 1
  # Materialize both successful reads: process substitutions can hide stat/find
  # failures and make two incomplete streams appear equal.
  if ! { release_tree_metadata "$STAGE" > "$metadata_dir/staged" &&
         release_tree_metadata "$release" > "$metadata_dir/release" &&
         cmp -s "$metadata_dir/staged" "$metadata_dir/release"; }; then
    rm -rf "$metadata_dir"
    echo "release tree permissions differ for $SHA; remove $release before reuse" >&2
    return 1
  fi
  rm -rf "$metadata_dir"
  if ! diff -qr -- "$STAGE" "$release" >/dev/null; then
    echo "staged release tree differs for $SHA; remove $release or use the identical immutable artifact" >&2
    return 1
  fi
}
if [[ -d "$RELEASE" ]]; then
  verify_release_reuse "$RELEASE"
else
  TMP_RELEASE="$(mktemp -d "$INSTALL_ROOT/releases/.${SHA}.tmp.XXXXXX")" || {
    echo "failed to create exclusive release staging directory for $SHA" >&2
    exit 1
  }
  cp -a "$STAGE/." "$TMP_RELEASE/"
  chmod -R u+rwX,go-rwx "$TMP_RELEASE"
  [[ "$PROFILE" != native ]] || chmod 0755 "$TMP_RELEASE/bin/commanderd"
  if ! mv -T -n "$TMP_RELEASE" "$RELEASE"; then
    [[ -d "$RELEASE" ]] || { echo "failed to publish immutable release $SHA" >&2; exit 1; }
  fi
  # GNU mv -n can return success after skipping a concurrent winner.
  if [[ -e "$TMP_RELEASE" ]]; then
    verify_release_reuse "$RELEASE"
    rm -rf "$TMP_RELEASE"
  fi
  TMP_RELEASE=""
fi
# CHE-200 inventory identity: the tarball digest is not derivable from the extracted tree, so
# record it next to the release (never inside it, the tree must stay byte-identical for reuse).
ARTIFACT_DIGEST_FILE="$INSTALL_ROOT/releases/$SHA.artifact.sha256"
read_artifact_digest_record() {
  node - "$1" <<'NODE'
const fs = require('node:fs');
let fd;
try {
  fd = fs.openSync(process.argv[2], fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  const stat = fs.fstatSync(fd);
  if (!stat.isFile()) throw new Error('artifact digest record is not a regular file');
  if (stat.size < 64 || stat.size > 65) throw new Error('artifact digest record has invalid size');
  // One bounded read also detects growth after fstat without following a replacement path.
  const data = Buffer.alloc(66);
  const bytes = fs.readSync(fd, data, 0, data.length, 0);
  const digest = data.subarray(0, bytes).toString('utf8');
  if (!/^[0-9a-f]{64}\n?$/i.test(digest)) throw new Error('artifact digest record is malformed');
  process.stdout.write(`${digest.trim().toLowerCase()}\n`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (fd !== undefined) fs.closeSync(fd);
}
NODE
}
if [[ -e "$ARTIFACT_DIGEST_FILE" || -L "$ARTIFACT_DIGEST_FILE" ]]; then
  RECORDED_HASH="$(read_artifact_digest_record "$ARTIFACT_DIGEST_FILE")" || {
    echo "artifact digest record for $SHA is unsafe" >&2
    exit 1
  }
  if [[ "$RECORDED_HASH" != "${ACTUAL_HASH,,}" ]]; then
    echo "artifact digest ${ACTUAL_HASH,,} differs from recorded $RECORDED_HASH for staged release $SHA; use the identical immutable artifact or remove the release" >&2
    exit 1
  fi
else
  TMP_DIGEST_FILE="$(mktemp "$INSTALL_ROOT/releases/.${SHA}.artifact.sha256.tmp.XXXXXX")" || {
    echo "failed to create exclusive artifact digest staging file for $SHA" >&2
    exit 1
  }
  node - "$TMP_DIGEST_FILE" "${ACTUAL_HASH,,}" <<'NODE'
const fs = require('node:fs');
let fd;
try {
  fd = fs.openSync(process.argv[2], fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0) throw new Error('artifact digest staging file is unsafe');
  fs.fchmodSync(fd, 0o600);
  fs.writeFileSync(fd, `${process.argv[3]}\n`);
  fs.fsyncSync(fd);
} finally {
  if (fd !== undefined) fs.closeSync(fd);
}
NODE
  # link is an atomic create-if-absent; -T never follows a destination directory link.
  ln -T "$TMP_DIGEST_FILE" "$ARTIFACT_DIGEST_FILE" 2>/dev/null || true
  rm -f "$TMP_DIGEST_FILE"
  TMP_DIGEST_FILE=""
  RECORDED_HASH="$(read_artifact_digest_record "$ARTIFACT_DIGEST_FILE")" || {
    echo "artifact digest record for $SHA is unsafe" >&2
    exit 1
  }
  [[ "$RECORDED_HASH" == "${ACTUAL_HASH,,}" ]] || {
    echo "concurrent artifact digest record for $SHA differs; use the identical immutable artifact" >&2
    exit 1
  }
fi
if [[ "$SCOPE" == system || "$SCOPE" == conflict ]]; then
  echo "user_unit=skipped"
else
  # Publish the check-only pair on activation, never on a stage-only install.
  # Older artifacts lack this optional feature. Preserve operator masks and
  # existing opt-ins; refuse unexpected unit drift before activating a release.
  update_units="$RELEASE/deploy/linux/chefgroep-commander-update-check"
  if (( ACTIVATE == 1 )) && [[ -f "$update_units.timer" && -f "$update_units.service" && -x "$RELEASE/deploy/linux/update.sh" && -f "$RELEASE/deploy/linux/check-update.mjs" ]]; then
    validate_update_unit_target() {
      local source="$1" target="$UNIT_ROOT/${1##*/}"
      if [[ -L "$target" ]]; then
        [[ "$(readlink -- "$target")" == /dev/null ]] && return 0
      elif [[ ! -e "$target" ]]; then
        return 0
      elif [[ -f "$target" ]] && cmp -s -- "$source" "$target"; then
        return 0
      fi
      echo "refusing to overwrite operator-managed update unit: $target" >&2
      return 1
    }
    # Preflight both paths before touching either unit or the daemon definition.
    for source in "$update_units.service" "$update_units.timer"; do
      validate_update_unit_target "$source" || exit 1
    done
    for source in "$update_units.service" "$update_units.timer"; do
      target="$UNIT_ROOT/${source##*/}"
      validate_update_unit_target "$source" || exit 1
      [[ ! -e "$target" && ! -L "$target" ]] || continue
      temporary_unit="$(mktemp "$UNIT_ROOT/.commander-update-unit.XXXXXX")"
      # Atomic create-if-absent: do not replace a mask or unit installed concurrently.
      if ! install -m 0644 -- "$source" "$temporary_unit" || ! ln -T -- "$temporary_unit" "$target"; then
        rm -f -- "$temporary_unit"
        echo "unable to install update unit without replacing existing path: $target" >&2
        exit 1
      fi
      rm -f -- "$temporary_unit"
    done
  fi
  install -m 0644 "$RELEASE/deploy/linux/chefgroep-commander.service" "$UNIT_ROOT/chefgroep-commander.service"
fi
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
