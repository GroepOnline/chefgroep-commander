#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf 'usage: %s [branch]\n' "${0##*/}" >&2
  printf 'Dispatch CI and CodeQL on the admitted shared OCI fallback group.\n' >&2
  printf 'Defaults to the current git branch. Both runs are verified to target the\n' >&2
  printf 'same resolved commit; a moved branch fails closed instead of splitting evidence.\n' >&2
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
workflows=(ci.yml codeql.yml)

# 'gh workflow run --ref' names a branch, never a commit: pin the resolved head
# now so dispatched runs can be verified against one immutable SHA.
sha="$(gh api "repos/${repo}/commits/${ref}" --jq .sha)"
printf 'Resolved %s@%s -> %s\n' "$repo" "$ref" "$sha" >&2

# Preflight both workflows for workflow_dispatch on the pinned ref before any
# dispatch lands; a partial dispatch on a branch without the trigger is split
# evidence, not a recoverable skip.
for workflow in "${workflows[@]}"; do
  content="$(gh api "repos/${repo}/contents/.github/workflows/${workflow}?ref=${sha}" --jq .content)"
  if ! printf '%s' "$content" | base64 -d | grep -q '^  workflow_dispatch:'; then
    printf 'error: %s does not declare workflow_dispatch on %s; refusing partial dispatch\n' \
      "$workflow" "$sha" >&2
    exit 2
  fi
done

printf 'Dispatching CI and CodeQL on %s for %s@%s\n' "$runner_group" "$repo" "$sha" >&2
dispatched_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
for workflow in "${workflows[@]}"; do
  gh workflow run "$workflow" --repo "$repo" --ref "$ref" -f runner_group="$runner_group"
done

# The ref may advance between resolve and dispatch; only a run pinned to the
# resolved SHA counts as evidence for this commit. Foreign dispatches in the
# same window are ignored rather than prematurely rejecting a valid dispatch.
verify_run() {
  local workflow="$1" attempts=18
  local runs matched seen
  for ((i = 0; i < attempts; i += 1)); do
    runs="$(gh run list --repo "$repo" --workflow "$workflow" --branch "$ref" \
      --event workflow_dispatch --limit 10 --json databaseId,headSha,createdAt)"
    read -r matched seen < <(printf '%s' "$runs" | node -e '
      const rows = JSON.parse(require("fs").readFileSync(0, "utf8"));
      const cutoff = Date.parse(process.argv[1]) - 30000;
      const want = process.argv[2];
      const recent = rows.filter((row) => Date.parse(row.createdAt) >= cutoff);
      const ours = recent.find((row) => row.headSha === want);
      process.stdout.write((ours ? "match" : "none") + " " +
        (recent.length ? recent.map((row) => String(row.headSha).slice(0, 12)).join(",") : "-") + "\n");
    ' "$dispatched_at" "$sha")
    if [[ "$matched" == "match" ]]; then
      printf '%s dispatched on resolved head %s\n' "$workflow" "$sha" >&2
      return 0
    fi
    sleep 5
  done
  printf 'error: no workflow_dispatch run for %s became visible at %s (saw: %s); inspect manually\n' \
    "$workflow" "$sha" "$seen" >&2
  return 1
}

for workflow in "${workflows[@]}"; do
  verify_run "$workflow"
done
printf 'Both fallback runs verified on %s. Inspect with: gh run list --repo %s --branch %s --limit 5\n' \
  "$sha" "$repo" "$ref" >&2
