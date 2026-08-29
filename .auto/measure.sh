#!/usr/bin/env bash
set -euo pipefail
export TMPDIR="${TMPDIR:-$HOME/tmp}"
mkdir -p "$TMPDIR"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
node --check packages/mcp-compat/src/search-core.js
exec node .auto/bench.mjs
