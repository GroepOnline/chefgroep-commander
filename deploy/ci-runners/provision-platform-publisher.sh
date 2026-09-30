#!/usr/bin/env bash
# Laptop-side wrapper: provisions the trusted release publisher on the platform
# VM through an Azure managed run-command. The VM has no inbound rules and no
# tailnet, so SSH is not used. The short-lived registration token travels only
# as a protected run-command parameter, which Azure does not echo back.
#
#   deploy/ci-runners/provision-platform-publisher.sh
set -euo pipefail

RG="${RG:-rg-chef-platform-weu}"
VM="${VM:-chef-platform-az-01}"
REPO="GroepOnline/chefgroep-commander"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cat "$HERE/bootstrap-platform-publisher.sh" "$HERE/bootstrap-runner-toolchain.sh" > "$work/script.sh"

token="$(chef-gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token)"
[ -n "$token" ] || { echo "could not mint a registration token" >&2; exit 1; }

az vm run-command create -g "$RG" --vm-name "$VM" --name provision-publisher \
  --script @"$work/script.sh" --protected-parameters "RUNNER_TOKEN=$token" \
  --timeout-in-seconds 5400 --async-execution false -o none
unset token

az vm run-command show -g "$RG" --vm-name "$VM" --name provision-publisher --instance-view \
  --query '{state:instanceView.executionState,exit:instanceView.exitCode,tail:instanceView.output}' -o json |
  python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["state"], d["exit"]); print("\n".join((d["tail"] or "").splitlines()[-25:]))'
chef-gh api "repos/$REPO/actions/runners" --jq '.runners[] | select(.name=="platform-commander-publisher") | [.name,.status,([.labels[].name]|join(","))] | @tsv'
