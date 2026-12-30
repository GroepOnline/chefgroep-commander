#!/usr/bin/env bash
# Local pre-push parity check for .github/workflows/linear-linkage.yml (enforce: true).
# Verifies that the current branch name or unpushed commit messages reference a
# Linear issue key (1GR-<number>) or include a `LINEAR-EXEMPT: <reason>` line.
set -euo pipefail

if [[ "${CHEF_SKIP_LINEAR_CHECK:-0}" == "1" ]]; then
  if [[ "${CI:-}" == "true" || "${CI:-}" == "1" ]]; then
    echo "check-linear-linkage-local: CHEF_SKIP_LINEAR_CHECK=1 is forbidden when CI=${CI}" >&2
    exit 1
  fi
  echo "check-linear-linkage-local: skipped via CHEF_SKIP_LINEAR_CHECK=1" >&2
  exit 0
fi

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "check-linear-linkage-local: not inside a Git work tree" >&2
  exit 2
fi

branch=""
if ! branch="$(git symbolic-ref --quiet --short HEAD 2>/dev/null)"; then
  # Detached HEAD: skip automatically.
  exit 0
fi

case "$branch" in
  main|master)
    exit 0
    ;;
esac

key_pattern='(^|[^A-Za-z0-9])1GR-[0-9]+([^0-9]|$)'
exempt_pattern='^[[:space:]]*LINEAR-EXEMPT:[[:space:]]*[^[:space:]]'

if printf '%s\n' "$branch" | grep -qiE "$key_pattern"; then
  exit 0
fi

commit_text=""
if git rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
  commit_text="$(git log --format=%B origin/main..HEAD 2>/dev/null || true)"
elif git rev-parse --verify --quiet HEAD >/dev/null 2>&1; then
  commit_text="$(git log -1 --format=%B HEAD 2>/dev/null || true)"
fi

if [[ -n "$commit_text" ]]; then
  if printf '%s\n' "$commit_text" | grep -qiE "$key_pattern"; then
    exit 0
  fi
  if printf '%s\n' "$commit_text" | grep -qE "$exempt_pattern"; then
    exit 0
  fi
fi

cat >&2 <<EOF
check-linear-linkage-local: missing Linear issue reference for branch '$branch'

GitHub Actions enforces Linear linkage (linear-linkage.yml, enforce: true).
Fix before pushing using one of:
  1. Rename the branch to include a Linear key:
       git branch -m "feat/1GR-<number>-short-description"
  2. Include a Linear key (e.g. 1GR-2836) in an unpushed commit subject or body.
  3. For truly untracked chores, add a line to an unpushed commit body:
       LINEAR-EXEMPT: <brief reason>
     (and apply label 'ci:no-linear-issue' on the PR).

To bypass locally for a one-off push (forbidden in CI):
  CHEF_SKIP_LINEAR_CHECK=1 git push
EOF
exit 1
