#!/usr/bin/env bash
# Prove the merge-gate, in one command (shared .githooks kit v1.0.0).
#
# Runs the repository's canonical local merge-gate and, only on success, stamps
# the currently staged tree so `.githooks/pre-push` can verify that this exact
# content was green. CI remains the trust anchor for merged code.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
PY="${CHEF_VERIFY_PYTHON:-python3}"

exec "$PY" "$ROOT/scripts/verify_gate.py" run
