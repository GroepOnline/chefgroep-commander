#!/usr/bin/env bash
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
SHA="${1:-$(git -C "$ROOT" rev-parse HEAD)}"
OUT_DIR="${2:-$ROOT/dist}"
git -C "$ROOT" cat-file -e "$SHA^{commit}"
TREE="$(git -C "$ROOT" rev-parse "$SHA^{tree}")"
EPOCH="$(git -C "$ROOT" show -s --format=%ct "$SHA")"
SHORT="$(git -C "$ROOT" rev-parse --short=12 "$SHA")"
NAME="chefgroep-commander-${SHORT}.tar.gz"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/release" "$OUT_DIR"

git -C "$ROOT" archive "$SHA" -- \
  package.json Cargo.toml Cargo.lock packages crates deploy/linux \
  | tar -x -C "$STAGE/release"

cat > "$STAGE/release/release-manifest.json" <<JSON
{
  "schema_version": 1,
  "product": "chefgroep-commander",
  "git_sha": "$SHA",
  "git_tree": "$TREE",
  "source_date_epoch": $EPOCH,
  "node_min": "22.13.0",
  "artifact_format": "runtime-tar-gzip-v1"
}
JSON
(
  cd "$STAGE/release"
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
)

tar --sort=name --mtime="@$EPOCH" --owner=0 --group=0 --numeric-owner \
  -C "$STAGE/release" -cf - . | gzip -n > "$OUT_DIR/$NAME"
HASH="$(sha256sum "$OUT_DIR/$NAME" | awk '{print $1}')"
printf '%s  %s\n' "$HASH" "$NAME" > "$OUT_DIR/$NAME.sha256"
printf 'artifact=%s\nsha256=%s\ngit_sha=%s\ngit_tree=%s\n' \
  "$OUT_DIR/$NAME" "$HASH" "$SHA" "$TREE"
