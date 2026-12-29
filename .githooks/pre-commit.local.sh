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
# Scan staged changes with repo-specific secret rules while GIT_INDEX_FILE is active.
node scripts/ci/check-staged-secrets.mjs
# Run shared staged secret, whitespace, and token-limit gates while GIT_INDEX_FILE is active.
staged_gates_tarball="tools/staged-gates/groeponline-staged-gates-1.1.0.tgz"
staged_gates_sha256="6104a55c6625930da18da0956bec804f8015a81fbd1223169296291538cb4c76"
if [[ ! -f "$staged_gates_tarball" ]]; then
  echo "staged-gates: missing pinned tarball $staged_gates_tarball" >&2
  exit 1
fi
staged_gates_actual_sha256=""
if command -v sha256sum >/dev/null 2>&1; then
  staged_gates_actual_sha256="$(sha256sum "$staged_gates_tarball" | awk '{print $1}')" || staged_gates_actual_sha256=""
elif command -v shasum >/dev/null 2>&1; then
  staged_gates_actual_sha256="$(shasum -a 256 "$staged_gates_tarball" | awk '{print $1}')" || staged_gates_actual_sha256=""
else
  staged_gates_actual_sha256="$(node -e 'const fs=require("node:fs"),c=require("node:crypto");process.stdout.write(c.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"));' "$staged_gates_tarball")" || staged_gates_actual_sha256=""
fi
if [[ "$staged_gates_actual_sha256" != "$staged_gates_sha256" ]]; then
  echo "staged-gates: tarball SHA-256 mismatch for $staged_gates_tarball (expected $staged_gates_sha256, got ${staged_gates_actual_sha256:-missing})" >&2
  exit 1
fi
staged_gates_tmp="$(mktemp -d)"
trap 'rm -rf "${staged_gates_tmp:-}"' EXIT
tar -xzf "$staged_gates_tarball" -C "$staged_gates_tmp"
node "$staged_gates_tmp/package/bin/chefgroep-staged-gates.mjs" staged
