#!/usr/bin/env bash
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
# shellcheck source=deploy/linux/native-exec.sh
source "$ROOT/deploy/linux/native-exec.sh"
SHA="${1:-$(git -C "$ROOT" rev-parse HEAD)}"
OUT_DIR="${2:-$ROOT/dist}"
BUILD_IMAGE="${COMMANDER_NATIVE_BUILD_IMAGE:-}"
GLIBC_MAX="${COMMANDER_NATIVE_GLIBC_MAX:-}"
ZIG_TARGET="${COMMANDER_NATIVE_ZIG_TARGET:-}"
BUILD_BACKEND="host"
ZIG_VERSION=""
CARGO_ZIGBUILD_VERSION=""

git -C "$ROOT" cat-file -e "$SHA^{commit}"
[[ -z "$BUILD_IMAGE" || -z "$ZIG_TARGET" ]] || { echo "native build image and zig target are mutually exclusive" >&2; exit 1; }
command -v docker >/dev/null 2>&1 || [[ -z "$BUILD_IMAGE" ]] || { echo "docker is required for pinned native build image" >&2; exit 1; }

BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT
mkdir -p "$BUILD/src" "$BUILD/target"
git -C "$ROOT" archive "$SHA" -- Cargo.toml Cargo.lock crates | tar -x -C "$BUILD/src"

if [[ -n "$BUILD_IMAGE" ]]; then
  BUILD_BACKEND="container"
  [[ "$BUILD_IMAGE" =~ @sha256:[0-9a-f]{64}$ ]] || { echo "native build image must be pinned by sha256 digest" >&2; exit 1; }
  [[ "$GLIBC_MAX" =~ ^[0-9]+\.[0-9]+$ ]] || { echo "COMMANDER_NATIVE_GLIBC_MAX is required with pinned build image" >&2; exit 1; }
  RUSTC_VERSION="$(docker run --rm "$BUILD_IMAGE" /usr/local/cargo/bin/rustc -Vv | tr '\n' ';' | sed 's/;*$//')"
  CARGO_VERSION="$(docker run --rm "$BUILD_IMAGE" /usr/local/cargo/bin/cargo -V)"
  TARGET="$(docker run --rm "$BUILD_IMAGE" /usr/local/cargo/bin/rustc -vV | sed -n 's/^host: //p')"
  [[ -n "$TARGET" ]] || { echo "unable to determine rust target from build image" >&2; exit 1; }
  docker run --rm \
    --user "$(id -u):$(id -g)" \
    -e HOME=/tmp \
    -e CARGO_HOME=/tmp/cargo-home \
    -e CARGO_INCREMENTAL=0 \
    -e SOURCE_DATE_EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")" \
    -e RUSTFLAGS="--remap-path-prefix=/workspace/src=/workspace/chefgroep-commander" \
    -e CARGO_TARGET_DIR=/workspace/target \
    -v "$BUILD/src:/workspace/src:ro" \
    -v "$BUILD/target:/workspace/target" \
    "$BUILD_IMAGE" \
    /usr/local/cargo/bin/cargo build --manifest-path /workspace/src/Cargo.toml --release --locked -p commanderd
elif [[ -n "$ZIG_TARGET" ]]; then
  BUILD_BACKEND="zig"
  [[ "$GLIBC_MAX" =~ ^[0-9]+\.[0-9]+$ ]] || { echo "COMMANDER_NATIVE_GLIBC_MAX is required with zig native build" >&2; exit 1; }
  [[ "$ZIG_TARGET" == *".$GLIBC_MAX" ]] || { echo "zig target must end with .$GLIBC_MAX" >&2; exit 1; }
  TARGET="${ZIG_TARGET%.$GLIBC_MAX}"
  [[ "$TARGET" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid zig native target" >&2; exit 1; }
  command -v cargo >/dev/null 2>&1 || { echo "cargo is required on the native build runner" >&2; exit 1; }
  command -v rustc >/dev/null 2>&1 || { echo "rustc is required on the native build runner" >&2; exit 1; }
  command -v zig >/dev/null 2>&1 || { echo "zig is required on the native build runner" >&2; exit 1; }
  command -v cargo-zigbuild >/dev/null 2>&1 || { echo "cargo-zigbuild is required on the native build runner" >&2; exit 1; }
  ZIG_VERSION="$(zig version)"
  CARGO_ZIGBUILD_VERSION="$(cargo-zigbuild -V | awk '{print $2}')"
  [[ "$ZIG_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "unable to determine zig version" >&2; exit 1; }
  [[ "$CARGO_ZIGBUILD_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "unable to determine cargo-zigbuild version" >&2; exit 1; }
  RUSTC_VERSION="$(rustc -Vv | tr '\n' ';' | sed 's/;*$//')"
  CARGO_VERSION="$(cargo -V)"
  # ziglang/zig#36490: zig <=0.16 races LLVM target initialization across
  # concurrent lazy sub-compilations (compiler_rt, ubsan, libc, libunwind), so
  # a cold-cache link can die with "LLVM failed to parse" on the kernel-versioned
  # gnu triple. Warm the zig cache for this exact target first — each probe is
  # a trivial link retried until it lands — so the release link below only
  # reads cached runtime objects and never enters the racy path. Remove once
  # the pinned zig carries the upstream fix.
  zig_cache_warm() {
    local probe="$BUILD/zig-cache-warm.c" log="$BUILD/zig-cache-warm.log"
    local cache_root="${XDG_CACHE_HOME:-$HOME/.cache}/zig"
    # `zig cc` wants the zig triple (arch-os-abi), not the rust triple:
    # x86_64-unknown-linux-gnu.2.36 parses "unknown" as the OS. Strip the
    # vendor; no-op when ZIG_TARGET is already in zig form.
    local zig_target="${ZIG_TARGET/-unknown-linux-/-linux-}"
    printf 'int main(void){return 0;}\n' > "$probe"
    local attempt
    for attempt in {1..12}; do
      if zig cc -target "$zig_target" -o "$BUILD/zig-cache-warm" "$probe" 2>"$log" &&
         zig cc -target "$zig_target" -fsanitize=undefined -o "$BUILD/zig-cache-warm-ubsan" "$probe" 2>>"$log"; then
        return 0
      fi
      rm -rf "$cache_root"
    done
    echo "zig cache warm failed after $attempt attempts for $zig_target" >&2
    cat "$log" >&2
    return 1
  }
  run_zigbuild() {
    SOURCE_DATE_EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")" \
    CARGO_INCREMENTAL=0 \
    RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }--remap-path-prefix=$BUILD/src=/workspace/chefgroep-commander" \
    CARGO_TARGET_DIR="$BUILD/target" \
    cargo zigbuild --manifest-path "$BUILD/src/Cargo.toml" --release --locked -p commanderd --target "$ZIG_TARGET"
  }
  zig_cache_warm
  zigbuild_attempt=0
  until run_zigbuild; do
    zigbuild_attempt=$((zigbuild_attempt + 1))
    if [[ $zigbuild_attempt -ge 3 ]]; then
      echo "cargo zigbuild failed after $zigbuild_attempt attempts for $ZIG_TARGET" >&2
      exit 1
    fi
    echo "cargo zigbuild failed; re-warming zig cache before retry" >&2
    zig_cache_warm
  done
else
  command -v cargo >/dev/null 2>&1 || { echo "cargo is required on the native build runner" >&2; exit 1; }
  command -v rustc >/dev/null 2>&1 || { echo "rustc is required on the native build runner" >&2; exit 1; }
  TARGET="$(rustc -vV | sed -n 's/^host: //p')"
  [[ -n "$TARGET" ]] || { echo "unable to determine rust target" >&2; exit 1; }
  RUSTC_VERSION="$(rustc -Vv | tr '\n' ';' | sed 's/;*$//')"
  CARGO_VERSION="$(cargo -V)"
  SOURCE_DATE_EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")" \
  CARGO_INCREMENTAL=0 \
  RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }--remap-path-prefix=$BUILD/src=/workspace/chefgroep-commander" \
  CARGO_TARGET_DIR="$BUILD/target" \
  cargo build --manifest-path "$BUILD/src/Cargo.toml" --release --locked -p commanderd
fi

if [[ "$BUILD_BACKEND" == zig ]]; then
  BINARY="$BUILD/target/$TARGET/release/commanderd"
else
  BINARY="$BUILD/target/release/commanderd"
fi
[[ -x "$BINARY" ]] || { echo "commanderd binary missing after build" >&2; exit 1; }
OBJDUMP="$(native_objdump "$TARGET")" || { echo "unsupported native target: $TARGET" >&2; exit 1; }
command -v "$OBJDUMP" >/dev/null 2>&1 || { echo "$OBJDUMP is required to verify native ABI" >&2; exit 1; }
GLIBC_REQUIRED="$("$OBJDUMP" -T "$BINARY" | grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' | sed 's/^GLIBC_//' | sort -Vu | tail -1)"
[[ "$GLIBC_REQUIRED" =~ ^[0-9]+\.[0-9]+$ ]] || { echo "unable to determine commanderd GLIBC requirement" >&2; exit 1; }
if [[ -n "$GLIBC_MAX" ]]; then
  HIGHEST="$(printf '%s\n%s\n' "$GLIBC_REQUIRED" "$GLIBC_MAX" | sort -Vu | tail -1)"
  [[ "$HIGHEST" == "$GLIBC_MAX" ]] || {
    echo "commanderd requires GLIBC_$GLIBC_REQUIRED, above supported GLIBC_$GLIBC_MAX" >&2
    exit 1
  }
fi

set +e
SMOKE_OUTPUT="$(native_exec "$TARGET" "$BINARY" 2>&1)"
SMOKE_STATUS=$?
set -e
[[ $SMOKE_STATUS -eq 2 && "$SMOKE_OUTPUT" == *"usage: commanderd"* ]] || {
  echo "commanderd smoke failed (status=$SMOKE_STATUS)" >&2
  exit 1
}
COMMANDER_RUNTIME_DEPS_CACHE=0 \
COMMANDER_NATIVE_BINARY="$BINARY" \
COMMANDER_NATIVE_TARGET="$TARGET" \
COMMANDER_RUSTC_VERSION="$RUSTC_VERSION" \
COMMANDER_CARGO_VERSION="$CARGO_VERSION" \
COMMANDER_GLIBC_REQUIRED="$GLIBC_REQUIRED" \
COMMANDER_NATIVE_BUILD_IMAGE="$BUILD_IMAGE" \
COMMANDER_NATIVE_BUILD_BACKEND="$BUILD_BACKEND" \
COMMANDER_NATIVE_ZIG_VERSION="$ZIG_VERSION" \
COMMANDER_NATIVE_CARGO_ZIGBUILD_VERSION="$CARGO_ZIGBUILD_VERSION" \
COMMANDER_NATIVE_ZIG_TARGET="$ZIG_TARGET" \
  "$ROOT/scripts/build-release-artifact.sh" "$SHA" "$OUT_DIR"
