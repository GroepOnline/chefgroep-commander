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
  # Validate locally before minting a JIT credential or building a remote command.
  case "$slot" in
    az-spot-commander-ci|az-spot-commander-ci-2|az-spot-commander-artifact) ;;
    *) echo "unknown runner slot: $slot" >&2; exit 2 ;;
  esac
  echo "== $slot =="
  token="$(gh api "repos/$REPO/actions/runners/registration-token" --jq .token)"
  [[ -n "$token" ]] || { echo "empty runner registration token" >&2; exit 1; }
  # Never place the short-lived token in SSH command arguments.
  # Bash receives an escaped export on SSH stdin; the upstream runner
  # config.sh still requires --token as a brief argument on the target host.
  { printf 'export RUNNER_TOKEN=%q\n' "$token"; cat "$BOOTSTRAP"; } |
    ssh -i "$SSH_KEY" -o BatchMode=yes "$HOST" "bash -s -- register '$slot'"
done
