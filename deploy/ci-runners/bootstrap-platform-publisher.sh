#!/usr/bin/env bash
# Root-side provisioning of the trusted Commander release publisher on the
# dedicated release VM (no PR runners on that host). Delivered by
# provision-platform-publisher.sh through an Azure managed run-command, with
# the toolchain bootstrap appended after the __BOOTSTRAP__ marker and the
# organization registration token as the protected parameter RUNNER_TOKEN.
#
# The publisher user has no sudo. It is in the docker group because release
# publication pushes the verified multi-platform image to GHCR; Docker access
# is root-equivalent and is acceptable only because this host never runs
# pull-request code.
set -euo pipefail

PUBLISHER_USER="${PUBLISHER_USER:-ghr-publisher}"
SLOT="${SLOT:-chef-release-sec-01}"
LABELS="${LABELS:-artifact-builder,release-publisher}"
ORG_URL="https://github.com/GroepOnline"
RUNNER_GROUP="${RUNNER_GROUP:-commander-release-publisher}"
HOME_DIR="/home/$PUBLISHER_USER"
SELF="${BASH_SOURCE[0]}"
NODESOURCE_GPG_SHA256="b42e0321dabdc24e892115da705cf061167eac12a317f23d329862d0aa0a271d"
NODESOURCE_GPG_FPR="6F71F525282841EEDAF851B42F59B5F99B1BE0B4"
RUNNER_VERSION="2.337.0"
RUNNER_SHA256="70920811a4f8ad4328818682bca5c6469c1c942fab52448868071d0063816613"
# The registration token arrives only through the Azure run-command protected
# parameter, which managed run-commands expose as an environment variable.
# Reading it from $1 would pin it on this script's argv for the whole run.
RUNNER_TOKEN="${RUNNER_TOKEN:-}"

[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
need=()
[ -r /etc/ssl/certs/ca-certificates.crt ] || need+=(ca-certificates)
command -v curl >/dev/null || need+=(curl)
command -v git >/dev/null || need+=(git)
command -v jq >/dev/null || need+=(jq)
command -v gpg >/dev/null || need+=(gnupg)
command -v docker >/dev/null || need+=(docker.io)
if [ "${#need[@]}" -gt 0 ]; then
  apt-get update -y
  apt-get install -y "${need[@]}"
fi
if [ "$(env -u FORCE_COLOR node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)" -lt 22 ]; then
  install -d -m 0755 /etc/apt/keyrings
  nodesource_key_tmp="$(mktemp)"
  trap 'rm -f "${nodesource_key_tmp:-}"' EXIT
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o "$nodesource_key_tmp"
  if ! printf '%s  %s\n' "$NODESOURCE_GPG_SHA256" "$nodesource_key_tmp" | sha256sum --check --status; then
    rm -f "$nodesource_key_tmp"
    echo "NodeSource GPG key SHA-256 verification failed" >&2
    exit 1
  fi
  nodesource_fpr="$(gpg --show-keys --with-colons "$nodesource_key_tmp" | awk -F: '$1 == "fpr" { print $10; exit }')"
  if [ "$nodesource_fpr" != "$NODESOURCE_GPG_FPR" ]; then
    rm -f "$nodesource_key_tmp"
    echo "NodeSource GPG key fingerprint mismatch: got ${nodesource_fpr:-none}, expected $NODESOURCE_GPG_FPR" >&2
    exit 1
  fi
  gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg "$nodesource_key_tmp"
  rm -f "$nodesource_key_tmp"
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -y
  apt-get install -y nodejs
fi
systemctl enable --now docker

id "$PUBLISHER_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$PUBLISHER_USER"
usermod -aG docker "$PUBLISHER_USER"
if id -nG "$PUBLISHER_USER" | tr ' ' '\n' | grep -qxE 'sudo|admin|wheel|lxd|adm'; then
  echo "$PUBLISHER_USER must not hold privileged groups" >&2
  exit 1
fi
chmod 700 "$HOME_DIR"

sed -n '/^__BOOTSTRAP__$/,$p' "$SELF" | tail -n +2 > "$HOME_DIR/bootstrap-runner-toolchain.sh"
chown "$PUBLISHER_USER:" "$HOME_DIR/bootstrap-runner-toolchain.sh"
chmod 700 "$HOME_DIR/bootstrap-runner-toolchain.sh"
runuser -u "$PUBLISHER_USER" -- bash -lc "cd && bash ./bootstrap-runner-toolchain.sh runner"

runner_root="$HOME_DIR/actions-runners"
dir="$runner_root/$SLOT"
matching_dirs=()
while IFS= read -r -d '' marker; do
  [ "$(jq -r '.agentName // empty' "$marker")" = "$SLOT" ] || continue
  matching_dirs+=("$(dirname "$marker")")
done < <(find "$runner_root" -mindepth 2 -maxdepth 2 -type f -name .runner -print0 2>/dev/null || true)
[ "${#matching_dirs[@]}" -le 1 ] || {
  echo "multiple local runner registrations claim identity $SLOT" >&2
  exit 3
}
if [ "${#matching_dirs[@]}" -eq 1 ]; then
  dir="${matching_dirs[0]}"
fi
if [ -f "$dir/.runner" ]; then
  current_name="$(jq -r '.agentName // empty' "$dir/.runner")"
  current_url="$(jq -r '.gitHubUrl // empty' "$dir/.runner")"
  current_group="$(jq -r '.poolName // empty' "$dir/.runner")"
  [ "$current_name" = "$SLOT" ] && [ "$current_url" = "$ORG_URL" ] && [ "$current_group" = "$RUNNER_GROUP" ] || {
    echo "existing runner identity mismatch: name=$current_name url=$current_url group=$current_group" >&2
    exit 3
  }
else
  [ -n "${RUNNER_TOKEN:-}" ] || { echo "RUNNER_TOKEN protected parameter required" >&2; exit 2; }
  # Runner v2.337 reads ACTIONS_RUNNER_INPUT_TOKEN, masks it, then removes it.
  # The token travels only on stdin and that environment input, never argv
  # (argv of runuser/bash/config.sh children is world-readable via /proc).
  # shellcheck disable=SC2016
  printf '%s\n' "$RUNNER_TOKEN" | runuser -u "$PUBLISHER_USER" -- bash -c '
    set -euo pipefail
    umask 077
    IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN
    export ACTIONS_RUNNER_INPUT_TOKEN
    root="$HOME/actions-runners"
    tarball="$root/actions-runner-linux-x64-$6.tar.gz"
    [ -f "$tarball" ] || { echo "missing pinned runner archive: $tarball" >&2; exit 1; }
    printf "%s  %s\n" "$7" "$tarball" | sha256sum --check --status
    mkdir -p "$1"
    tar -xzf "$tarball" -C "$1"
    "$1/config.sh" --unattended --url "$2" --runnergroup "$4" --name "$3" --labels "$5" --replace
  ' _ "$dir" "$ORG_URL" "$SLOT" "$RUNNER_GROUP" "$LABELS" "$RUNNER_VERSION" "$RUNNER_SHA256"
  unset RUNNER_TOKEN
fi
chmod 600 "$dir/.credentials" "$dir/.credentials_rsaparams" 2>/dev/null || true
[ -f "$dir/.service" ] || (cd "$dir" && ./svc.sh install "$PUBLISHER_USER")
(cd "$dir" && ./svc.sh start)
service_name="$(cat "$dir/.service")"
[ -n "$service_name" ] || { echo "runner service marker is empty" >&2; exit 4; }
systemctl is-active "$service_name"
exit 0
# shellcheck disable=SC2317
__BOOTSTRAP__
