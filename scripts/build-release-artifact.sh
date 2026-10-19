#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=runtime-deps.sh
source "$SCRIPT_DIR/runtime-deps.sh"
ROOT="$(git rev-parse --show-toplevel)"
SHA="${1:-$(git -C "$ROOT" rev-parse HEAD)}"
OUT_DIR="${2:-$ROOT/dist}"
NATIVE_BINARY="${COMMANDER_NATIVE_BINARY:-}"
NATIVE_TARGET="${COMMANDER_NATIVE_TARGET:-}"
RUSTC_VERSION="${COMMANDER_RUSTC_VERSION:-}"
CARGO_VERSION="${COMMANDER_CARGO_VERSION:-}"
GLIBC_REQUIRED="${COMMANDER_GLIBC_REQUIRED:-}"
NATIVE_BUILD_IMAGE="${COMMANDER_NATIVE_BUILD_IMAGE:-}"
NATIVE_BUILD_BACKEND="${COMMANDER_NATIVE_BUILD_BACKEND:-}"
NATIVE_ZIG_VERSION="${COMMANDER_NATIVE_ZIG_VERSION:-}"
NATIVE_CARGO_ZIGBUILD_VERSION="${COMMANDER_NATIVE_CARGO_ZIGBUILD_VERSION:-}"
NATIVE_ZIG_TARGET="${COMMANDER_NATIVE_ZIG_TARGET:-}"

git -C "$ROOT" cat-file -e "$SHA^{commit}"
SHA="$(git -C "$ROOT" rev-parse "$SHA^{commit}")"
# Security-patched vendored npm tarballs (file: deps) must travel with package.json/package-lock.json.
PATCHED_DEPS=()
if git -C "$ROOT" cat-file -e "$SHA:patched-deps" 2>/dev/null; then PATCHED_DEPS=(patched-deps); fi
# Ingress needs its pinned runtime lock and checksum manifest inside every shipped release.
THIRD_PARTY=()
if git -C "$ROOT" cat-file -e "$SHA:third_party" 2>/dev/null; then THIRD_PARTY=(third_party); fi
TREE="$(git -C "$ROOT" rev-parse "$SHA^{tree}")"
EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")"
SHORT="$(git -C "$ROOT" rev-parse --short=12 "$SHA")"
PROFILE="source"
NAME="chefgroep-commander-${SHORT}.tar.gz"
if [[ -n "$NATIVE_BINARY" || -n "$NATIVE_TARGET" ]]; then
  [[ -f "$NATIVE_BINARY" && -x "$NATIVE_BINARY" && -n "$NATIVE_TARGET" ]] || {
    echo "native artifact requires executable COMMANDER_NATIVE_BINARY and COMMANDER_NATIVE_TARGET" >&2
    exit 2
  }
  [[ "$NATIVE_TARGET" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid native target" >&2; exit 2; }
  PROFILE="native"
  NAME="chefgroep-commander-${SHORT}-${NATIVE_TARGET}.tar.gz"
fi

if [[ "$PROFILE" != native ]]; then
  SOURCE="$(mktemp -d)"; trap 'rm -rf "$SOURCE"' EXIT
  git -C "$ROOT" archive "$SHA" -- package.json package-lock.json Cargo.toml Cargo.lock packages crates deploy/linux ${PATCHED_DEPS[@]+"${PATCHED_DEPS[@]}"} ${THIRD_PARTY[@]+"${THIRD_PARTY[@]}"} | tar -x -C "$SOURCE"
  exec "$ROOT/scripts/build-runtime-from-source.sh" "$SOURCE" "$SHA" "$TREE" "$EPOCH" "$OUT_DIR"
fi

commander_adopt_parent_lifetime
STAGE="$(mktemp -d)"
trap 'commander_stop_parent_watcher; rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/release" "$OUT_DIR"
git -C "$ROOT" archive "$SHA" -- \
  package.json package-lock.json Cargo.toml Cargo.lock packages crates deploy/linux ${PATCHED_DEPS[@]+"${PATCHED_DEPS[@]}"} ${THIRD_PARTY[@]+"${THIRD_PARTY[@]}"} \
  | tar -x -C "$STAGE/release"

# Artifacts must be runnable outside a checkout. Install only the exact locked
# production dependency graph into the staged tree; lifecycle scripts and bin
# links are deliberately disabled.
commander_install_production_deps "$STAGE/release"

VERSION="$(node -e 'const fs=require("node:fs"); const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const v=(typeof p.version==="string"?p.version:"").trim(); process.stdout.write(v);' "$STAGE/release/package.json")"
[[ -n "$VERSION" ]] || { echo "missing or empty version in staged package.json ($STAGE/release/package.json)" >&2; exit 2; }

mkdir -p "$STAGE/release/bin"
install -m 0755 "$NATIVE_BINARY" "$STAGE/release/bin/commanderd"
BINARY_HASH="$(sha256sum "$STAGE/release/bin/commanderd" | awk '{print $1}')"
node - "$STAGE/release/release-manifest.json" "$SHA" "$TREE" "$EPOCH" "$NATIVE_TARGET" "$BINARY_HASH" "$RUSTC_VERSION" "$CARGO_VERSION" "$VERSION" "$GLIBC_REQUIRED" "$NATIVE_BUILD_IMAGE" "$NATIVE_BUILD_BACKEND" "$NATIVE_ZIG_VERSION" "$NATIVE_CARGO_ZIGBUILD_VERSION" "$NATIVE_ZIG_TARGET" <<'NODE'
const fs = require('node:fs');
const [file, gitSha, gitTree, epoch, target, binarySha, rustc, cargo, version, glibcRequired, nativeBuildImage, nativeBuildBackend, nativeZigVersion, nativeCargoZigbuildVersion, nativeZigTarget] = process.argv.slice(2);
fs.writeFileSync(file, `${JSON.stringify({
  schema_version: 2,
  product: 'chefgroep-commander',
  version,
  git_sha: gitSha,
  git_tree: gitTree,
  source_date_epoch: Number(epoch),
  node_min: '22.22.1',
  artifact_format: 'runtime-native-tar-gzip-v2',
  native_target: target,
  commanderd_path: 'bin/commanderd',
  commanderd_sha256: binarySha,
  rustc_version: rustc || null,
  cargo_version: cargo || null,
  linux_glibc_required: glibcRequired || null,
  native_build_image: nativeBuildImage || null,
  native_build_backend: nativeBuildBackend || (nativeBuildImage ? 'container' : null),
  native_zig_version: nativeZigVersion || null,
  native_cargo_zigbuild_version: nativeCargoZigbuildVersion || null,
  native_zig_target: nativeZigTarget || null,
}, null, 2)}\n`);
NODE

(
  cd "$STAGE/release"
  find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
)
tar --sort=name --mtime="@$EPOCH" --owner=0 --group=0 --numeric-owner \
  -C "$STAGE/release" -cf - . | gzip -n > "$OUT_DIR/$NAME"
HASH="$(sha256sum "$OUT_DIR/$NAME" | awk '{print $1}')"
printf '%s  %s\n' "$HASH" "$NAME" > "$OUT_DIR/$NAME.sha256"
printf 'artifact=%s\nsha256=%s\ngit_sha=%s\ngit_tree=%s\nprofile=%s\nversion=%s\n' \
  "$OUT_DIR/$NAME" "$HASH" "$SHA" "$TREE" "$PROFILE" "$VERSION"
printf 'native_target=%s\ncommanderd_sha256=%s\n' "$NATIVE_TARGET" "$BINARY_HASH"
