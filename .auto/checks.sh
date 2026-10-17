#!/usr/bin/env bash
set -euo pipefail
export TMPDIR="${TMPDIR:-$HOME/tmp}"
mkdir -p "$TMPDIR"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
node --check packages/mcp-compat/src/search-core.js
# Suppress pass noise; keep failures.
OUT="$(mktemp "$TMPDIR/autoresearch-checks.XXXXXX")"
trap 'rm -f "$OUT"' EXIT
node --test tests/files/search-core.test.mjs tests/files/search-remainder.test.mjs tests/golden/files-search.test.mjs >"$OUT" 2>&1 || {
  tail -n 80 "$OUT"
  exit 1
}
