#!/usr/bin/env bash
# Operator-side wrapper: provisions the trusted release publisher on the
# dedicated Azure release VM through a managed run-command. The VM does not
# need SSH or tailnet access for provisioning. The short-lived registration
# token travels only as a protected run-command parameter, which Azure does not
# echo back.
#
#   deploy/ci-runners/provision-platform-publisher.sh
set -euo pipefail

SUBSCRIPTION="${SUBSCRIPTION:-0592e371-dd2b-4b0c-a0b6-4eaa6004267c}"
RG="${RG:-rg-chefgroep-release-sec}"
VM="${VM:-chef-release-sec-01}"
ORG="GroepOnline"
REPO="GroepOnline/chefgroep-commander"
RUNNER_GROUP="${RUNNER_GROUP:-commander-release-publisher}"
SLOT="${SLOT:-chef-release-sec-01}"
LABELS="${LABELS:-artifact-builder,release-publisher}"
REQUIRED_LABELS=(artifact-builder release-publisher)
GH_BIN="${GH_BIN:-gh}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

command -v "$GH_BIN" >/dev/null || { echo "GitHub CLI not found: $GH_BIN" >&2; exit 1; }
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cat "$HERE/bootstrap-platform-publisher.sh" "$HERE/bootstrap-runner-toolchain.sh" > "$work/script.sh"

mapfile -t group_ids < <(
  "$GH_BIN" api "orgs/$ORG/actions/runner-groups" |
    jq -r --arg name "$RUNNER_GROUP" '.runner_groups[] | select(.name==$name) | .id'
)
[ "${#group_ids[@]}" -eq 1 ] || {
  echo "expected exactly one runner group named $RUNNER_GROUP, found ${#group_ids[@]}" >&2
  exit 1
}
group_id="${group_ids[0]}"
"$GH_BIN" api "orgs/$ORG/actions/runner-groups/$group_id/repositories" --paginate \
  --jq '.repositories[].full_name' |
  grep -Fxq "$REPO" || { echo "runner group does not admit $REPO" >&2; exit 1; }

publisher_health() {
  local runners_json="$1"
  local runner_count runner_json label
  runner_count="$(jq -r '.runners | length' <<<"$runners_json")"
  [ "$runner_count" -eq 1 ] || {
    echo "runner group must contain exactly one runner, found $runner_count" >&2
    return 1
  }
  runner_json="$(jq -c --arg name "$SLOT" '.runners[] | select(.name==$name)' <<<"$runners_json")"
  [ -n "$runner_json" ] || { echo "expected runner $SLOT not found" >&2; return 1; }
  [ "$(jq -r '.status' <<<"$runner_json")" = "online" ] || {
    echo "runner is not online: $SLOT" >&2
    return 1
  }
  for label in "${REQUIRED_LABELS[@]}"; do
    jq -e --arg label "$label" 'any(.labels[]?; .name == $label)' <<<"$runner_json" >/dev/null || {
      echo "runner is missing required label: $label" >&2
      return 1
    }
  done
  jq -r '[.name,.status,([.labels[].name]|join(","))] | @tsv' <<<"$runner_json"
}

initial_runners_json="$("$GH_BIN" api "orgs/$ORG/actions/runner-groups/$group_id/runners?per_page=100")"
initial_runner_count="$(jq -r '.runners | length' <<<"$initial_runners_json")"
if [ "$initial_runner_count" -gt 0 ]; then
  if publisher_health "$initial_runners_json"; then
    echo "publisher already healthy; provisioning skipped"
    exit 0
  fi
  echo "existing runner group state is unhealthy; refusing automatic reprovision" >&2
  exit 1
fi

token="$("$GH_BIN" api -X POST "orgs/$ORG/actions/runners/registration-token" --jq .token)"
[ -n "$token" ] || { echo "could not mint an organization runner registration token" >&2; exit 1; }

az vm run-command create --subscription "$SUBSCRIPTION" -g "$RG" --vm-name "$VM" --name provision-publisher \
  --script @"$work/script.sh" \
  --parameters "RUNNER_GROUP=$RUNNER_GROUP" "SLOT=$SLOT" "LABELS=$LABELS" \
  --protected-parameters "RUNNER_TOKEN=$token" \
  --timeout-in-seconds 5400 --async-execution false -o none
unset token

az vm run-command show --subscription "$SUBSCRIPTION" -g "$RG" --vm-name "$VM" --name provision-publisher --instance-view \
  --query '{state:instanceView.executionState,exit:instanceView.exitCode,tail:instanceView.output}' -o json |
  python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["state"], d["exit"]); print("\n".join((d["tail"] or "").splitlines()[-25:]))'
publisher_health "$("$GH_BIN" api "orgs/$ORG/actions/runner-groups/$group_id/runners?per_page=100")"
