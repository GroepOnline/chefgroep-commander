#!/usr/bin/env bash
# Canonical local merge-gate entrypoint for chefgroep-commander.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
PY="${CHEF_VERIFY_PYTHON:-python3}"

node scripts/ci-local.mjs --profile full "$@"
"$PY" scripts/scan_secrets.py
"$PY" scripts/verify_gate.py self-test
