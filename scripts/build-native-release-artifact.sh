#!/usr/bin/env bash
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
SHA="${1:-$(git -C "$ROOT" rev-parse HEAD)}"
OUT_DIR="${2:-$ROOT/dist}"
git -C "$ROOT" cat-file -e "$SHA^{commit}"
command -v cargo >/dev/null 2>&1 || { echo "cargo is required on the native build runner" >&2; exit 1; }
command -v rustc >/dev/null 2>&1 || { echo "rustc is required on the native build runner" >&2; exit 1; }

BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT
mkdir -p "$BUILD/src" "$BUILD/target"
git -C "$ROOT" archive "$SHA" -- Cargo.toml Cargo.lock crates | tar -x -C "$BUILD/src"
TARGET="$(rustc -vV | sed -n 's/^host: //p')"
[[ -n "$TARGET" ]] || { echo "unable to determine rust target" >&2; exit 1; }
RUSTC_VERSION="$(rustc -Vv | tr '\n' ';' | sed 's/;*$//')"
CARGO_VERSION="$(cargo -V)"
SOURCE_DATE_EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")" \
CARGO_INCREMENTAL=0 \
RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }--remap-path-prefix=$BUILD/src=/workspace/chefgroep-commander" \
CARGO_TARGET_DIR="$BUILD/target" \
cargo build --manifest-path "$BUILD/src/Cargo.toml" --release --locked -p commanderd
BINARY="$BUILD/target/release/commanderd"
[[ -x "$BINARY" ]] || { echo "commanderd binary missing after build" >&2; exit 1; }
set +e
SMOKE_OUTPUT="$("$BINARY" 2>&1)"
SMOKE_STATUS=$?
set -e
[[ $SMOKE_STATUS -eq 2 && "$SMOKE_OUTPUT" == *"usage: commanderd"* ]] || {
  echo "commanderd smoke failed (status=$SMOKE_STATUS)" >&2
  exit 1
}
COMMANDER_NATIVE_BINARY="$BINARY" \
COMMANDER_NATIVE_TARGET="$TARGET" \
COMMANDER_RUSTC_VERSION="$RUSTC_VERSION" \
COMMANDER_CARGO_VERSION="$CARGO_VERSION" \
  "$ROOT/scripts/build-release-artifact.sh" "$SHA" "$OUT_DIR"
