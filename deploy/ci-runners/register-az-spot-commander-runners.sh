#!/usr/bin/env bash
# Laptop-side wrapper: provisions the az-spot-commander runners end to end.
# Fetches a fresh registration token via gh (chef-gh), then runs the
# idempotent bootstrap over SSH on az-spot-runner-01 as runneradm.
#
#   register-az-spot-commander-runners.sh [slot ...]   # default: all three
set -euo pipefail

SSH_KEY="$HOME/.ssh/id_az_runner"
HOST="runneradm@100.86.238.72"   # az-spot-runner-01 via Tailscale (tag:ci)
REPO="GroepOnline/chefgroep-commander"
HERE="$(cd "$(dirname "$0")" && pwd)"
BOOTSTRAP="$HERE/bootstrap-az-spot-runner.sh"

slots=("$@")
[ "${#slots[@]}" -gt 0 ] || slots=(az-spot-commander-ci az-spot-commander-ci-2 az-spot-commander-artifact)

for slot in "${slots[@]}"; do
  echo "== $slot =="
  token="$(gh api "repos/$REPO/actions/runners/registration-token" --jq .token)"
  ssh -i "$SSH_KEY" -o BatchMode=yes "$HOST" \
    "RUNNER_TOKEN='$token' bash -s" < "$BOOTSTRAP" register "$slot"
done
