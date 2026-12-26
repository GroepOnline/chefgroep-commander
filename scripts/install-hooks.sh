#!/usr/bin/env bash
# Enable the repository's tracked .githooks (shared .githooks kit v1.0.0).
# Portable across Linux, macOS, and Windows Git Bash.
set -euo pipefail

if [[ "${CHEF_SKIP_HOOKS_INSTALL:-0}" == "1" ]]; then
  echo "hooks install skipped (CHEF_SKIP_HOOKS_INSTALL=1)"
  exit 0
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

if ! command -v git >/dev/null 2>&1 || ! git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  echo "hooks install skipped (not inside a git worktree)"
  exit 0
fi

if [[ ! -d "$ROOT/.githooks" ]]; then
  echo "hooks install failed: missing $ROOT/.githooks directory" >&2
  exit 1
fi

for hook in pre-commit pre-push commit-msg; do
  if [[ ! -f "$ROOT/.githooks/$hook" ]]; then
    echo "hooks install failed: missing $ROOT/.githooks/$hook" >&2
    exit 1
  fi
done

git -C "$ROOT" config core.hooksPath .githooks

for f in \
  "$ROOT/.githooks/pre-commit" \
  "$ROOT/.githooks/pre-push" \
  "$ROOT/.githooks/commit-msg" \
  "$ROOT/.githooks/pre-commit.local.sh" \
  "$ROOT/.githooks/pre-commit.post.sh" \
  "$ROOT/scripts/install-hooks.sh" \
  "$ROOT/scripts/scan-staged-secrets.sh" \
  "$ROOT/scripts/check-conventional-commit.sh" \
  "$ROOT/scripts/check_staged_token_limits.py" \
  "$ROOT/scripts/scan_secrets.py" \
  "$ROOT/scripts/verify_gate.py" \
  "$ROOT/scripts/verify_gate.sh" \
  "$ROOT/scripts/ci.sh" \
  "$ROOT/scripts/ci-local.sh"; do
  if [[ -f "$f" ]]; then
    chmod +x "$f" 2>/dev/null || true
  fi
done

echo "core.hooksPath -> $(git -C "$ROOT" config --get core.hooksPath)"
echo "hooks install done: pre-commit (secrets, whitespace, token-limits, gate + stamp), commit-msg (conventional), pre-push (verify stamp)"

PY="${CHEF_VERIFY_PYTHON:-python3}"
if command -v "$PY" >/dev/null 2>&1 && [[ -f "$ROOT/scripts/verify_gate.py" ]]; then
  "$PY" "$ROOT/scripts/verify_gate.py" status || true
fi
