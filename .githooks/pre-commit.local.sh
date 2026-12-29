#!/usr/bin/env bash
# Repo-specific pre-stage hook for chefgroep-commander.
# Runs with Git's commit index env vars intact.
set -euo pipefail

# Block accidental direct commits to main (override only with ALLOW_MAIN_COMMIT=1).
current_branch="$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
if [[ "$current_branch" == "main" && "${ALLOW_MAIN_COMMIT:-0}" != "1" ]]; then
  echo "pre-commit: direct commits to 'main' are blocked. Create a feature/fix branch first." >&2
  exit 1
fi

# Format staged source first, then regenerate from the formatted content.
npx lint-staged
# Check native evidence against Git's final commit index, including --only/-a.
node scripts/check-commanderd-staging.mjs
# Fail closed when a graph input or output differs between index and worktree:
# the generator fingerprints worktree contents, so partially staged inputs
# would commit outputs that describe source outside this commit.
node scripts/check-graph-staging.mjs
# Stage only known generated paths; do not stage unrelated user changes.
node scripts/generate-agent-graph.mjs
node scripts/generate-agent-graph.mjs --check
git add -- docs/graph/agent-graph.json docs/graph/agent-graph.dot docs/graph/agent-graph.html wiki/Agent-Graph.md wiki/Code-Graph.md
# Staged secret scanning, whitespace checks, and token-limit checks run once in
# .githooks/pre-commit (shared .githooks kit) using exclusions aligned between
# .githooks/repo.json and .staged-gates.json. Running verify-hooks here verifies
# @groeponline/staged-gates wiring without duplicating staged checks.
STAGED_GATES_TARBALL="tools/staged-gates/groeponline-staged-gates-1.1.0.tgz"
STAGED_GATES_SHA256="6104a55c6625930da18da0956bec804f8015a81fbd1223169296291538cb4c76"

verify_tarball_sha256() {
  local tarball="$1"
  local expected="$2"
  local actual=""
  if [[ ! -f "$tarball" ]]; then
    echo "staged-gates: missing pinned tarball $tarball" >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$tarball" | awk '{print $1}')" || actual=""
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$tarball" | awk '{print $1}')" || actual=""
  else
    actual="$(node -e 'const fs=require("node:fs"),c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"));' "$tarball")" || actual=""
  fi
  if [[ "$actual" != "$expected" ]]; then
    echo "staged-gates: tarball SHA-256 mismatch for $tarball (expected $expected, got ${actual:-missing})" >&2
    exit 1
  fi
}

staged_gates_tmp="$(mktemp -d)"
trap 'rm -rf "${staged_gates_tmp:-}"' EXIT
if [[ ! -f "$STAGED_GATES_TARBALL" ]]; then
  echo "staged-gates: missing pinned tarball $STAGED_GATES_TARBALL" >&2
  exit 1
fi
cp "$STAGED_GATES_TARBALL" "$staged_gates_tmp/staged-gates.tgz"
verify_tarball_sha256 "$staged_gates_tmp/staged-gates.tgz" "$STAGED_GATES_SHA256"
tar -xzf "$staged_gates_tmp/staged-gates.tgz" -C "$staged_gates_tmp"
node "$staged_gates_tmp/package/bin/chefgroep-staged-gates.mjs" verify-hooks
