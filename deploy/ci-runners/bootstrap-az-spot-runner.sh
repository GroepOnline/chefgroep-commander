#!/usr/bin/env bash
# Idempotent provisioning for the az-spot-commander runners on az-spot-runner-01.
# Run ON the VM as runneradm (see register-az-spot-commander-runners.sh on the
# laptop for the full flow). Pins must match the assertions in ci.yml:
# rustc 1.98.0, zig 0.16.0, cargo-zigbuild 0.23.4.
#
#   bootstrap-az-spot-runner.sh tools              # install/repair toolchain
#   bootstrap-az-spot-runner.sh verify             # fail-closed pin check
#   RUNNER_TOKEN=... bootstrap-az-spot-runner.sh register <slot>
#
# Slots: az-spot-commander-ci (pr-isolated,heavy),
#        az-spot-commander-ci-2 (pr-isolated),
#        az-spot-commander-artifact (artifact-pr).
set -euo pipefail

REPO_URL="https://github.com/GroepOnline/chefgroep-commander"
RUNNER_VERSION="2.337.0"
RUNNER_SHA256="70920811a4f8ad4328818682bca5c6469c1c942fab52448868071d0063816613"
RUST_TOOLCHAIN="1.98.0"
ZIGLANG_VERSION="0.16.0"
CARGO_ZIGBUILD_VERSION="0.23.4"
RUNNER_ROOT="$HOME/actions-runners"

slot_labels() {
  case "$1" in
    az-spot-commander-ci)       echo "pr-isolated,heavy" ;;
    az-spot-commander-ci-2)     echo "pr-isolated" ;;
    az-spot-commander-artifact) echo "artifact-pr" ;;
    *) echo "unknown slot: $1" >&2; return 2 ;;
  esac
}

install_system_deps() {
  local need=()
  command -v git >/dev/null        || need+=(git)
  command -v jq >/dev/null         || need+=(jq)
  command -v shellcheck >/dev/null || need+=(shellcheck)
  command -v docker >/dev/null     || need+=(docker.io)
  # aarch64 release leg: cross ABI check and qemu startup probe (ADR-0019).
  command -v qemu-aarch64 >/dev/null || need+=(qemu-user)
  command -v aarch64-linux-gnu-objdump >/dev/null || need+=(binutils-aarch64-linux-gnu)
  [ -d /usr/aarch64-linux-gnu/lib ] || need+=(libc6-arm64-cross)
  local node_major
  node_major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  if [ "$node_major" -lt 22 ]; then
    echo "system node < 22 or missing; install Node 22.x (deb.nodesource.com) first" >&2
    exit 1
  fi
  if [ "${#need[@]}" -gt 0 ]; then
    # Noninteractive: a password prompt would hang an SSH provisioner.
    sudo -n apt-get update -y
    sudo -n apt-get install -y "${need[@]}"
  fi
}

install_tools() {
  install_system_deps
  # rustup with the pinned toolchain (ci.yml asserts $HOME/.cargo/bin).
  if [ ! -x "$HOME/.cargo/bin/rustup" ]; then
    curl -fsSL https://sh.rustup.rs | bash -s -- -y --default-toolchain "$RUST_TOOLCHAIN" --profile minimal
  fi
  "$HOME/.cargo/bin/rustup" toolchain install "$RUST_TOOLCHAIN" --profile minimal
  "$HOME/.cargo/bin/rustup" toolchain list | grep -F "$RUST_TOOLCHAIN-"
  "$HOME/.cargo/bin/rustup" target add --toolchain "$RUST_TOOLCHAIN" aarch64-unknown-linux-gnu

  # uv (official installer, user-local) -> zig via the pinned ziglang tool.
  if ! command -v uv >/dev/null && [ ! -x "$HOME/.local/bin/uv" ]; then
    curl -fsSL https://astral.sh/uv/install.sh | bash
  fi
  "$(command -v uv || echo "$HOME/.local/bin/uv")" tool install "ziglang==$ZIGLANG_VERSION"
  # The ziglang wheel only exposes `python-zig`; CI and cargo-zigbuild call `zig`.
  ln -sfn "$HOME/.local/bin/python-zig" "$HOME/.local/bin/zig"

  # cargo-zigbuild pinned, installed with the pinned toolchain.
  if [ ! -x "$HOME/.cargo/bin/cargo-zigbuild" ] ||
     [ "$("$HOME/.cargo/bin/cargo-zigbuild" -V | awk '{print $2}')" != "$CARGO_ZIGBUILD_VERSION" ]; then
    "$HOME/.cargo/bin/cargo" "+$RUST_TOOLCHAIN" install --locked "cargo-zigbuild@$CARGO_ZIGBUILD_VERSION"
  fi

  # Runner tarball (sha256-verified, reused across slots).
  mkdir -p "$RUNNER_ROOT"
  local tarball="$RUNNER_ROOT/actions-runner-linux-x64-$RUNNER_VERSION.tar.gz"
  if [ ! -f "$tarball" ] || ! printf '%s  %s\n' "$RUNNER_SHA256" "$tarball" | sha256sum --check --status; then
    curl -fsSL "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-linux-x64-$RUNNER_VERSION.tar.gz" -o "$tarball"
    printf '%s  %s\n' "$RUNNER_SHA256" "$tarball" | sha256sum --check
  fi
  verify
}

verify() {
  local fail=0
  [ "$("$HOME/.cargo/bin/rustc" +"$RUST_TOOLCHAIN" -V | awk '{print $2}')" = "$RUST_TOOLCHAIN" ] || { echo "FAIL rustc $RUST_TOOLCHAIN"; fail=1; }
  [ "$("$HOME/.local/bin/zig" version)" = "$ZIGLANG_VERSION" ] || { echo "FAIL zig $ZIGLANG_VERSION"; fail=1; }
  [ "$("$HOME/.cargo/bin/cargo-zigbuild" -V | awk '{print $2}')" = "$CARGO_ZIGBUILD_VERSION" ] || { echo "FAIL cargo-zigbuild $CARGO_ZIGBUILD_VERSION"; fail=1; }
  "$HOME/.cargo/bin/rustup" target list --installed --toolchain "$RUST_TOOLCHAIN" | grep -qx aarch64-unknown-linux-gnu || { echo "FAIL rust target aarch64-unknown-linux-gnu"; fail=1; }
  command -v qemu-aarch64 >/dev/null && command -v aarch64-linux-gnu-objdump >/dev/null && [ -d /usr/aarch64-linux-gnu/lib ] || { echo "FAIL aarch64 cross probe tools"; fail=1; }
  [ "$("$RUNNER_ROOT/az-spot-commander-ci/config.sh" --version 2>/dev/null || echo none)" = "$RUNNER_VERSION" ] || echo "note: runner ci slot not provisioned yet"
  [ "$fail" = 0 ] && echo "verify OK: rustc=$RUST_TOOLCHAIN zig=$ZIGLANG_VERSION cargo-zigbuild=$CARGO_ZIGBUILD_VERSION"
  exit "$fail"
}

register_slot() {
  umask 077
  local slot="$1"
  local dir="$RUNNER_ROOT/$slot"
  [ -n "${RUNNER_TOKEN:-}" ] || { echo "RUNNER_TOKEN env required" >&2; exit 2; }
  local labels; labels="$(slot_labels "$slot")"
  [ ! -L "$dir" ] && [ ! -L "$dir/.runner" ] && [ ! -L "$dir/.service" ] || { echo "symlinked runner directory/registration refused" >&2; exit 1; }
  mkdir -p "$dir"
  chmod 700 "$dir"
  for credential in "$dir/.credentials" "$dir/.credentials_rsaparams"; do
    [ ! -L "$credential" ] || { echo "symlinked runner credential refused" >&2; exit 1; }
    [ ! -f "$credential" ] || chmod 600 "$credential"
  done
  if [ ! -f "$dir/.runner" ]; then
    local tarball="$RUNNER_ROOT/actions-runner-linux-x64-$RUNNER_VERSION.tar.gz"
    if [ ! -f "$tarball" ] || ! printf '%s  %s\n' "$RUNNER_SHA256" "$tarball" | sha256sum --check --status; then
      echo "runner tarball missing or failed digest check; run: $0 tools" >&2
      exit 1
    fi
    tar -xzf "$tarball" -C "$dir"
    "$dir/config.sh" --unattended --url "$REPO_URL" --token "$RUNNER_TOKEN" \
      --name "$slot" --labels "$labels" --replace
  fi
  # Registration and systemd installation are separate steps. Recover a prior
  # interrupted install without minting another runner identity. svc.sh requires
  # root for system units, but the installed service must run as this operator.
  if [ ! -f "$dir/.service" ]; then
    sudo -n "$dir/svc.sh" install "$(id -un)"
  fi
  # config.sh may regenerate these files even when the directory already existed.
  for credential in "$dir/.credentials" "$dir/.credentials_rsaparams"; do
    [ ! -L "$credential" ] || { echo "symlinked runner credential refused" >&2; exit 1; }
    [ ! -f "$credential" ] || chmod 600 "$credential"
  done
  sudo -n "$dir/svc.sh" start
  systemctl is-active "actions.runner.GroepOnline-chefgroep-commander.$slot.service"
}

case "${1:-}" in
  tools)    install_tools ;;
  verify)   verify ;;
  register) register_slot "${2:?slot required}" ;;
  *) echo "usage: $0 tools|verify|register <slot>" >&2; exit 2 ;;
esac
