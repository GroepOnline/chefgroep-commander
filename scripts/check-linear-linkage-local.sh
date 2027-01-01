#!/usr/bin/env bash
# Local pre-push parity check for .github/workflows/linear-linkage.yml (enforce: true).
# Parses Git pre-push stdin ref lines (<local_ref> <local_sha> <remote_ref> <remote_sha>)
# and verifies every pushed non-default branch ref against the CI Linear key regex
# (?<![A-Za-z0-9])1GR-[1-9][0-9]*(?![0-9]) (rejecting 1GR-0).
# When invoked directly with empty stdin (no ref lines), falls back to checking
# the current HEAD branch and its unpushed commits.
#
# Note on pre-push vs. CI scope: CI checks PR title, head branch, and PR body (plus
# label `ci:no-linear-issue` + PR body `LINEAR-EXEMPT: <reason>` for exemptions). Because
# PR metadata does not exist yet at `git push` time, commit messages are intentionally
# accepted as a local pre-PR proxy with an explicit stderr WARNING reminding the author
# to mirror the key or dual exemption on the PR so CI passes.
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

key_pattern='(^|[^A-Za-z0-9])1GR-[1-9][0-9]*([^0-9]|$)'
exempt_pattern='^[[:space:]]*LINEAR-EXEMPT:[[:space:]]*[^[:space:]]'

collect_commit_text() {
  local local_sha="$1"
  local remote_sha="$2"
  local text=""

  if ! git rev-parse --verify --quiet "${local_sha}^{commit}" >/dev/null 2>&1; then
    return 0
  fi

  if [[ -n "$remote_sha" && ! "$remote_sha" =~ ^0+$ ]] && git rev-parse --verify --quiet "${remote_sha}^{commit}" >/dev/null 2>&1; then
    text="$(git log --format=%B "${remote_sha}..${local_sha}" 2>/dev/null || true)"
  elif git rev-parse --verify --quiet origin/main >/dev/null 2>&1; then
    text="$(git log --format=%B "origin/main..${local_sha}" 2>/dev/null || true)"
  else
    text="$(git log -1 --format=%B "$local_sha" 2>/dev/null || true)"
  fi

  printf '%s' "$text"
}

check_branch_ref() {
  local branch="$1"
  local local_sha="$2"
  local remote_sha="$3"

  case "$branch" in
    main|master)
      return 0
      ;;
  esac

  if printf '%s\n' "$branch" | grep -qiE "$key_pattern"; then
    return 0
  fi

  local commit_text=""
  commit_text="$(collect_commit_text "$local_sha" "$remote_sha")"

  # Intentional pre-PR ergonomics: PR title, PR body, and labels do not exist yet
  # during `git push`. If the branch name lacks a key, allow commit-message matches
  # or `LINEAR-EXEMPT:` lines with an explicit stderr warning so authors who plan to
  # put the key or dual exemption in the PR title/body are not blocked from pushing.
  if [[ -n "$commit_text" ]]; then
    if printf '%s\n' "$commit_text" | grep -qiE "$key_pattern"; then
      echo "check-linear-linkage-local: WARNING: branch '$branch' has no Linear key; matched 1GR-<number> in commit message only. CI (.github/workflows/linear-linkage.yml) only checks PR title, head branch, and PR body—ensure the PR title or body includes the 1GR-<number> key." >&2
      return 0
    fi
    if printf '%s\n' "$commit_text" | grep -qE "$exempt_pattern"; then
      echo "check-linear-linkage-local: WARNING: branch '$branch' matched LINEAR-EXEMPT: in commit message only. CI (.github/workflows/linear-linkage.yml) requires BOTH label 'ci:no-linear-issue' AND a 'LINEAR-EXEMPT: <reason>' line in the PR body." >&2
      return 0
    fi
  fi

  cat >&2 <<EOF
check-linear-linkage-local: missing Linear issue reference for pushed branch '$branch'

GitHub Actions enforces Linear linkage (linear-linkage.yml, enforce: true) using
pattern (?<![A-Za-z0-9])1GR-[1-9][0-9]*(?![0-9]) (1GR-0 is rejected) across
PR title, head branch, and PR body only.

Fix before pushing using one of:
  1. Rename the branch to include a valid Linear key:
       git branch -m "feat/1GR-<number>-short-description"
  2. Include a valid Linear key (e.g. 1GR-2836) in the pushed commit message
     AND in the PR title or PR body.
  3. For truly untracked chores, add a line to the pushed commit body AND PR body:
       LINEAR-EXEMPT: <brief reason>
     together with the 'ci:no-linear-issue' label on the PR (dual exemption required in CI).

To bypass locally for a one-off push (forbidden in CI):
  CHEF_SKIP_LINEAR_CHECK=1 git push
EOF
  return 1
}

failed=0
saw_ref=0

while IFS=$' \t' read -r local_ref local_sha remote_ref remote_sha _extra || [[ -n "${local_ref:-}" ]]; do
  [[ -n "${local_ref:-}" && -n "${local_sha:-}" && -n "${remote_ref:-}" ]] || continue
  saw_ref=1

  # Skip remote branch/ref deletions.
  if [[ "$local_ref" == "(delete)" || "$local_sha" =~ ^0+$ ]]; then
    continue
  fi

  branch=""
  case "$remote_ref" in
    refs/heads/main|refs/heads/master)
      continue
      ;;
    refs/heads/*)
      branch="${remote_ref#refs/heads/}"
      ;;
    refs/*)
      # Skip non-branch refs such as refs/tags/* and refs/notes/*.
      continue
      ;;
    *)
      case "$local_ref" in
        refs/heads/main|refs/heads/master)
          continue
          ;;
        refs/heads/*)
          branch="${local_ref#refs/heads/}"
          ;;
        *)
          continue
          ;;
      esac
      ;;
  esac

  if ! check_branch_ref "$branch" "$local_sha" "${remote_sha:-}"; then
    failed=1
  fi
done

if [[ "$saw_ref" -eq 0 ]]; then
  head_branch=""
  if head_branch="$(git symbolic-ref --quiet --short HEAD 2>/dev/null)"; then
    head_sha="$(git rev-parse --verify --quiet HEAD 2>/dev/null || true)"
    if ! check_branch_ref "$head_branch" "$head_sha" ""; then
      failed=1
    fi
  fi
fi

if [[ "$failed" -ne 0 ]]; then
  exit 1
fi
exit 0
