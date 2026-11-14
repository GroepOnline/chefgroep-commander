#!/usr/bin/env bash
# Re-fetch the pinned Desktop Commander donor into vendor/.
# Does not touch the live Desktop Commander install.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCK="$ROOT/upstream.lock.json"
DEST="$ROOT/vendor/upstream-desktop-commander"
EXPECTED="$(python3 -c "import json; print(json.load(open('$LOCK'))['primary_donor']['commit'])")"
TAG="$(python3 -c "import json; print(json.load(open('$LOCK'))['primary_donor']['tag'])")"
REPO_URL="$(python3 -c "import json; print(json.load(open('$LOCK'))['primary_donor']['repository'])")"

WORKDIR="$(mktemp -d "${TMPDIR:-/tmp}/dc-upstream.XXXXXX")"
cleanup() { rm -rf "$WORKDIR"; }
trap cleanup EXIT

git clone --depth 1 --branch "$TAG" "$REPO_URL.git" "$WORKDIR/src"
got="$(git -C "$WORKDIR/src" rev-parse HEAD)"
if [[ "$got" != "$EXPECTED" ]]; then
  echo "import-upstream: SHA mismatch: got $got expected $EXPECTED" >&2
  exit 1
fi

rm -rf "$DEST"
mkdir -p "$DEST"
rsync -a \
  --exclude '.git/' \
  --exclude 'node_modules/' \
  --exclude 'dist/' \
  --exclude 'package-lock.json' \
  --exclude '1080_60.mp4' \
  --exclude 'screenshots/' \
  --exclude 'testemonials/' \
  --exclude 'header.png' \
  --exclude 'logo.png' \
  --exclude 'icon.png' \
  "$WORKDIR/src/" "$DEST/"

cat > "$DEST/PROVENANCE.txt" <<EOF
ChefGroep Commander vendor snapshot
NOT a production package. Do not npm-link this over the live Desktop Commander install.

source_repo: $REPO_URL
tag: $TAG
commit: $EXPECTED
license: MIT
omitted_from_snapshot: .git, node_modules, dist, package-lock.json, 1080_60.mp4, screenshots/, testemonials/, header.png, logo.png, icon.png
full_tree_is_reproducible_via: scripts/import-upstream.sh
EOF

echo "imported $TAG @ $EXPECTED -> $DEST"
