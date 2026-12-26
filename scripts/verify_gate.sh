#!/usr/bin/env bash
# Prove the merge-gate in one command and stamp the verified tree.
#
# Runs the canonical gate (`bash scripts/ci-local.sh`) with repository-local
# Git environment cleared, then restores the Git environment and stamps the
# exact tree so `.githooks/pre-push` can verify it in milliseconds.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
PY="${CHEF_VERIFY_PYTHON:-python3}"
GATE_CMD=(bash scripts/ci-local.sh)
GATE_LABEL="${GATE_CMD[*]}"

if ! git diff --quiet; then
  echo "verify-gate: worktree differs from index; run 'git add -A' or stash unstaged edits before stamping" >&2
  exit 1
fi

chef_git_dir="${GIT_DIR:-}"
chef_git_work_tree="${GIT_WORK_TREE:-}"
chef_git_index_file="${GIT_INDEX_FILE:-}"
chef_git_common_dir="${GIT_COMMON_DIR:-}"
chef_git_object_directory="${GIT_OBJECT_DIRECTORY:-}"
chef_git_alternate_object_directories="${GIT_ALTERNATE_OBJECT_DIRECTORIES:-}"
chef_git_prefix="${GIT_PREFIX:-}"
chef_git_quarantine_path="${GIT_QUARANTINE_PATH:-}"

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR \
  GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX \
  GIT_QUARANTINE_PATH

"${GATE_CMD[@]}"

if [[ -n "$chef_git_dir" ]]; then export GIT_DIR="$chef_git_dir"; else unset GIT_DIR; fi
if [[ -n "$chef_git_work_tree" ]]; then export GIT_WORK_TREE="$chef_git_work_tree"; else unset GIT_WORK_TREE; fi
if [[ -n "$chef_git_index_file" ]]; then export GIT_INDEX_FILE="$chef_git_index_file"; else unset GIT_INDEX_FILE; fi
if [[ -n "$chef_git_common_dir" ]]; then export GIT_COMMON_DIR="$chef_git_common_dir"; else unset GIT_COMMON_DIR; fi
if [[ -n "$chef_git_object_directory" ]]; then export GIT_OBJECT_DIRECTORY="$chef_git_object_directory"; else unset GIT_OBJECT_DIRECTORY; fi
if [[ -n "$chef_git_alternate_object_directories" ]]; then export GIT_ALTERNATE_OBJECT_DIRECTORIES="$chef_git_alternate_object_directories"; else unset GIT_ALTERNATE_OBJECT_DIRECTORIES; fi
if [[ -n "$chef_git_prefix" ]]; then export GIT_PREFIX="$chef_git_prefix"; else unset GIT_PREFIX; fi
if [[ -n "$chef_git_quarantine_path" ]]; then export GIT_QUARANTINE_PATH="$chef_git_quarantine_path"; else unset GIT_QUARANTINE_PATH; fi

"$PY" "$ROOT/scripts/verify_gate.py" record --gate "$GATE_LABEL"
