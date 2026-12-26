#!/usr/bin/env bash
# Repo-specific post-stage hook for chefgroep-commander (GIT_* cleared).
set -euo pipefail

node scripts/ci/check-repo-hygiene.mjs
npm run typecheck
