#!/usr/bin/env bash
# Remote path and phase are fixed/validated client values, expanded intentionally.
# shellcheck disable=SC2029
set -euo pipefail

mode="${1:-verify}"
[[ "$mode" = prepare || "$mode" = register || "$mode" = verify ]] || {
  echo 'usage: provision-bc-publisher.sh prepare|register|verify' >&2; exit 2;
}
target=ubuntu@bc-edge-1.tail86a8f2.ts.net
org=GroepOnline
repo=GroepOnline/chefgroep-commander
slot=bc-edge-1-commander-publisher
group_id=16
gh_bin="${GH_BIN:-gh}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
remote_script=/usr/local/lib/chefgroep-commander-publisher/bootstrap-bc-publisher.sh
ssh_options=(-T -o BatchMode=yes -o ConnectTimeout=8 -o ControlMaster=no)

group_json="$("$gh_bin" api "orgs/$org/actions/runner-groups/$group_id")"
jq -e '.name == "commander-release-publisher" and .visibility == "selected" and
  .allows_public_repositories == false and .restricted_to_workflows == true and
  (.selected_workflows | sort) == ([
    "GroepOnline/chefgroep-commander/.github/workflows/release-artifact.yml@refs/heads/main",
    "GroepOnline/chefgroep-commander/.github/workflows/release-publisher-smoke.yml@refs/heads/main"
  ] | sort)' <<< "$group_json" >/dev/null || {
    echo 'publisher group policy differs from the reviewed BC migration' >&2; exit 1;
  }
repos_json="$("$gh_bin" api "orgs/$org/actions/runner-groups/$group_id/repositories?per_page=100")"
jq -e --arg repo "$repo" '.total_count == 1 and .repositories[0].full_name == $repo' <<< "$repos_json" >/dev/null || {
  echo 'publisher group must admit only Commander' >&2; exit 1;
}
runners_json="$("$gh_bin" api "orgs/$org/actions/runner-groups/$group_id/runners?per_page=100")"
# The offline Azure registration may coexist during preparation, never an
# online second publisher or an unknown runner identity.
jq -e --arg slot "$slot" --arg mode "$mode" '.total_count <= 2 and
  ([.runners[] | select(.name == $slot)] | length) <= 1 and
  ([.runners[] | select(.name == "chef-release-sec-01")] | length) <= 1 and
  all(.runners[];
    (.name == $slot and ($mode == "verify" or .busy == false)) or
    (.name == "chef-release-sec-01" and .status == "offline" and .busy == false))' <<< "$runners_json" >/dev/null || {
  echo 'unexpected publisher group membership; refusing provisioning' >&2; exit 1;
}

ssh "${ssh_options[@]}" "$target" 'test "$(hostname)" = bc-edge-1 && test "$(uname -m)" = aarch64'
if [[ "$mode" = prepare ]]; then
  # Stream directly into a root-owned path; no executable staged in shared /tmp.
  ssh "${ssh_options[@]}" "$target" "sudo -n sh -c 'umask 077; mkdir -p /usr/local/lib/chefgroep-commander-publisher; cat > $remote_script.next; chmod 700 $remote_script.next; mv $remote_script.next $remote_script'" < "$here/bootstrap-bc-publisher.sh"
fi
expected="$(sha256sum "$here/bootstrap-bc-publisher.sh" | awk '{print $1}')"
actual="$(ssh "${ssh_options[@]}" "$target" "sudo -n sha256sum $remote_script" | awk '{print $1}')"
[[ "$actual" = "$expected" ]] || { echo 'remote bootstrap fingerprint mismatch; run prepare first' >&2; exit 1; }
if [[ "$mode" = register ]]; then
  # The short-lived token is an encrypted stdin payload and one config-process
  # input. It never appears in argv, the runner service or operator output.
  if jq -e --arg slot "$slot" 'any(.runners[]; .name == $slot)' <<< "$runners_json" >/dev/null; then
    # Existing server identity must match the on-host marker. Do not mint or
    # send an unused token, and never replace a mismatched registration.
    ssh "${ssh_options[@]}" "$target" "sudo -n bash $remote_script register" </dev/null
  else
    "$gh_bin" api -X POST "orgs/$org/actions/runners/registration-token" --jq .token |
      ssh "${ssh_options[@]}" "$target" "sudo -n bash $remote_script register"
  fi
else
  ssh "${ssh_options[@]}" "$target" "sudo -n bash $remote_script $mode"
fi
if [[ "$mode" = register || "$mode" = verify ]]; then
  "$gh_bin" api "orgs/$org/actions/runner-groups/$group_id/runners?per_page=100" |
    jq -e --arg slot "$slot" '.runners[] | select(.name == $slot) | . as $runner |
      .status == "online" and all(["ARM64", "artifact-builder", "release-publisher", "commander-publisher-rootless"][];
      . as $label | any($runner.labels[]; .name == $label))' >/dev/null
fi
