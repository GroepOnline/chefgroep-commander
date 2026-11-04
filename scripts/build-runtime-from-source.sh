#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=runtime-deps.sh
source "$SCRIPT_DIR/runtime-deps.sh"
SOURCE_DIR="${1:-}"; SHA="${2:-}"; TREE="${3:-}"; EPOCH="${4:-}"; OUT_DIR="${5:-dist}"
usage(){ echo "usage: $0 SOURCE_DIR GIT_SHA GIT_TREE SOURCE_DATE_EPOCH [OUT_DIR]" >&2; }
[[ -d "$SOURCE_DIR" && "$SHA" =~ ^[0-9a-f]{40}$ && "$TREE" =~ ^[0-9a-f]{40}$ && "$EPOCH" =~ ^[0-9]+$ ]] || { usage; exit 2; }
for required in package.json package-lock.json Cargo.toml Cargo.lock packages crates deploy/linux; do
  [[ -e "$SOURCE_DIR/$required" ]] || { echo "missing runtime source path: $required" >&2; exit 1; }
done
VERSION="$(node -e 'const fs=require("node:fs"); const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const v=(typeof p.version==="string"?p.version:"").trim(); process.stdout.write(v);' "$SOURCE_DIR/package.json")"
[[ -n "$VERSION" ]] || { echo "missing or empty version in $SOURCE_DIR/package.json" >&2; exit 2; }
SHORT="${SHA:0:12}"; NAME="chefgroep-commander-${SHORT}.tar.gz"
STAGE="$(mktemp -d)"
trap 'commander_stop_parent_watcher; rm -rf "$STAGE"' EXIT
commander_adopt_parent_lifetime
mkdir -p "$STAGE/release" "$OUT_DIR"
for path in package.json package-lock.json Cargo.toml Cargo.lock packages crates deploy/linux; do
  mkdir -p "$STAGE/release/$(dirname "$path")"
  cp -a "$SOURCE_DIR/$path" "$STAGE/release/$path"
done
if [[ -d "$SOURCE_DIR/patched-deps" ]]; then
  cp -a "$SOURCE_DIR/patched-deps" "$STAGE/release/patched-deps"
fi
if [[ -d "$SOURCE_DIR/third_party" ]]; then
  cp -a "$SOURCE_DIR/third_party" "$STAGE/release/third_party"
fi
commander_install_production_deps "$STAGE/release"
cat > "$STAGE/release/release-manifest.json" <<JSON
{
  "schema_version": 1,
  "product": "chefgroep-commander",
  "version": "$VERSION",
  "git_sha": "$SHA",
  "git_tree": "$TREE",
  "source_date_epoch": $EPOCH,
  "node_min": "22.22.1",
  "artifact_format": "runtime-tar-gzip-v1"
}
JSON
(
  cd "$STAGE/release"
  find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
)
tar --sort=name --mtime="@$EPOCH" --owner=0 --group=0 --numeric-owner \
  -C "$STAGE/release" -cf - . | gzip -n > "$OUT_DIR/$NAME"
HASH="$(sha256sum "$OUT_DIR/$NAME" | awk '{print $1}')"
printf '%s  %s\n' "$HASH" "$NAME" > "$OUT_DIR/$NAME.sha256"
printf 'artifact=%s\nsha256=%s\ngit_sha=%s\ngit_tree=%s\nversion=%s\n' "$OUT_DIR/$NAME" "$HASH" "$SHA" "$TREE" "$VERSION"
