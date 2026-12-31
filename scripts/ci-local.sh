#!/usr/bin/env bash
# Canonical local merge-gate entrypoint for chefgroep-commander.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
PY="${CHEF_VERIFY_PYTHON:-python3}"

commit_index_file="${CHEF_COMMIT_INDEX_FILE:-}"
unset CHEF_COMMIT_INDEX_FILE

ci_local_args=(--profile full)
if [[ "$#" -gt 0 ]]; then
  ci_local_args+=("$@")
fi
if [[ -n "$commit_index_file" ]]; then
  ci_local_args+=(--index-file "$commit_index_file")
fi

node scripts/ci-local.mjs "${ci_local_args[@]}"
"$PY" scripts/scan_secrets.py
"$PY" scripts/verify_gate.py self-test
if [[ -n "$commit_index_file" ]]; then
  GIT_INDEX_FILE="$commit_index_file" "$PY" scripts/lint_workflow_policy.py --check --staged
  GIT_INDEX_FILE="$commit_index_file" "$PY" scripts/check_staged_token_limits.py --tracked
  GIT_INDEX_FILE="$commit_index_file" "$PY" scripts/check_ci_parity_hygiene.py --tracked
else
  "$PY" scripts/lint_workflow_policy.py --check
  "$PY" scripts/check_staged_token_limits.py --tracked
  "$PY" scripts/check_ci_parity_hygiene.py --tracked
fi
