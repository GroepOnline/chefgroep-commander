#!/usr/bin/env bash
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
SHA="${1:-$(git -C "$ROOT" rev-parse HEAD)}"
OUT_DIR="${2:-$ROOT/dist}"
git -C "$ROOT" cat-file -e "$SHA^{commit}"
TREE="$(git -C "$ROOT" rev-parse "$SHA^{tree}")"
EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")"
SOURCE="$(mktemp -d)"; trap 'rm -rf "$SOURCE"' EXIT
git -C "$ROOT" archive "$SHA" -- package.json Cargo.toml Cargo.lock packages crates deploy/linux | tar -x -C "$SOURCE"
exec "$ROOT/scripts/build-runtime-from-source.sh" "$SOURCE" "$SHA" "$TREE" "$EPOCH" "$OUT_DIR"
