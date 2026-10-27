#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'usage: %s [branch]\n' "${0##*/}" >&2
  printf 'Dispatch CI and CodeQL on the admitted shared OCI fallback group.\n' >&2
  printf 'Defaults to the current git branch.\n' >&2
  exit 2
}

if [[ $# -gt 1 ]]; then
  usage
fi

ref="${1:-$(git branch --show-current)}"
if [[ -z "$ref" ]]; then
  printf 'error: detached HEAD; pass the branch explicitly\n' >&2
  exit 2
fi

repo="${GITHUB_REPOSITORY:-GroepOnline/chefgroep-commander}"
runner_group="chefgroep-ci-ephemeral"

printf 'Dispatching CI and CodeQL on %s for %s@%s\n' "$runner_group" "$repo" "$ref" >&2
gh workflow run ci.yml --repo "$repo" --ref "$ref" \
  -f runner_group="$runner_group"
gh workflow run codeql.yml --repo "$repo" --ref "$ref" \
  -f runner_group="$runner_group"
printf 'Dispatched. Inspect with: gh run list --repo %s --branch %s --limit 5\n' "$repo" "$ref" >&2
