#!/usr/bin/env bash
# Canonical local merge-gate entrypoint for chefgroep-commander.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
PY="${CHEF_VERIFY_PYTHON:-python3}"

commit_index_file="${CHEF_COMMIT_INDEX_FILE:-}"
unset CHEF_COMMIT_INDEX_FILE

prepush_args=("$@")
if [[ -n "$commit_index_file" ]]; then
  prepush_args+=(--index-file "$commit_index_file")
fi

if [[ "$#" -gt 0 || -n "$commit_index_file" ]]; then
  node scripts/prepush.mjs "${prepush_args[@]}"
else
  node scripts/prepush.mjs
fi
"$PY" scripts/scan_secrets.py
"$PY" scripts/verify_gate.py self-test
