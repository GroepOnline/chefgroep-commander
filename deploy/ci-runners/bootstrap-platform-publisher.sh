#!/usr/bin/env bash
# Root-side provisioning of the trusted Commander release publisher on the
# platform VM (no PR runners on that host). Delivered by
# provision-platform-publisher.sh through an Azure managed run-command, with
# the toolchain bootstrap appended after the __BOOTSTRAP__ marker and the
# registration token as the protected parameter RUNNER_TOKEN.
#
# The publisher user has no sudo. It is in the docker group because the
# non-PR x86_64 release leg builds inside the pinned Rust image; that is
# root-equivalent, which is acceptable only because this host never runs
# pull-request code.
set -euo pipefail

PUBLISHER_USER="${PUBLISHER_USER:-ghr-publisher}"
SLOT="${SLOT:-platform-commander-publisher}"
LABELS="artifact-builder"
REPO_URL="https://github.com/GroepOnline/chefgroep-commander"
HOME_DIR="/home/$PUBLISHER_USER"
SELF="${BASH_SOURCE[0]}"
RUNNER_TOKEN="${RUNNER_TOKEN:-${1:-}}"

[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl git jq shellcheck docker.io build-essential pkg-config \
  unzip python3-venv qemu-user binutils-aarch64-linux-gnu libc6-arm64-cross
if [ "$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)" -lt 22 ]; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
    gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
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
runuser -u "$PUBLISHER_USER" -- bash -lc "cd && bash ./bootstrap-runner-toolchain.sh tools"

dir="$HOME_DIR/actions-runners/$SLOT"
if [ ! -f "$dir/.runner" ]; then
  [ -n "${RUNNER_TOKEN:-}" ] || { echo "RUNNER_TOKEN protected parameter required" >&2; exit 2; }
  # shellcheck disable=SC2016
  runuser -u "$PUBLISHER_USER" -- bash -c '
    set -euo pipefail
    umask 077
    root="$HOME/actions-runners"
    tarball="$(ls "$root"/actions-runner-linux-x64-*.tar.gz | head -n1)"
    mkdir -p "$1"
    tar -xzf "$tarball" -C "$1"
    "$1/config.sh" --unattended --url "$2" --token "$4" --name "$3" --labels "$5" --replace
  ' _ "$dir" "$REPO_URL" "$SLOT" "$RUNNER_TOKEN" "$LABELS"
fi
chmod 600 "$dir/.credentials" "$dir/.credentials_rsaparams" 2>/dev/null || true
[ -f "$dir/.service" ] || (cd "$dir" && ./svc.sh install "$PUBLISHER_USER")
(cd "$dir" && ./svc.sh start)
systemctl is-active "actions.runner.GroepOnline-chefgroep-commander.$SLOT.service"
runuser -u "$PUBLISHER_USER" -- bash -lc "cd && bash ./bootstrap-runner-toolchain.sh verify" || true
exit 0
# shellcheck disable=SC2317
__BOOTSTRAP__
