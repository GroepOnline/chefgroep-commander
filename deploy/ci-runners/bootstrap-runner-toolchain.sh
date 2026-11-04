#!/usr/bin/env bash
# Shared Commander release/CI toolchain provisioning. No runner registration or cloud-host logic.
set -euo pipefail

RUNNER_VERSION="2.337.0"
RUNNER_SHA256="70920811a4f8ad4328818682bca5c6469c1c942fab52448868071d0063816613"
RUST_TOOLCHAIN="1.98.0"
ZIGLANG_VERSION="0.16.0"
CARGO_ZIGBUILD_VERSION="0.23.4"
RUNNER_ROOT="$HOME/actions-runners"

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
  node_major="$(env -u FORCE_COLOR node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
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

install_runner_archive() {
  mkdir -p "$RUNNER_ROOT"
  local tarball="$RUNNER_ROOT/actions-runner-linux-x64-$RUNNER_VERSION.tar.gz"
  if [ ! -f "$tarball" ] ||
     ! printf '%s  %s\n' "$RUNNER_SHA256" "$tarball" | sha256sum --check --status; then
    curl -fsSL \
      "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-linux-x64-$RUNNER_VERSION.tar.gz" \
      -o "$tarball"
    printf '%s  %s\n' "$RUNNER_SHA256" "$tarball" | sha256sum --check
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

  install_runner_archive
  verify
}

verify() {
  local fail=0
  [ "$("$HOME/.cargo/bin/rustc" +"$RUST_TOOLCHAIN" -V | awk '{print $2}')" = "$RUST_TOOLCHAIN" ] || { echo "FAIL rustc $RUST_TOOLCHAIN"; fail=1; }
  [ "$("$HOME/.local/bin/zig" version)" = "$ZIGLANG_VERSION" ] || { echo "FAIL zig $ZIGLANG_VERSION"; fail=1; }
  [ "$("$HOME/.cargo/bin/cargo-zigbuild" -V | awk '{print $2}')" = "$CARGO_ZIGBUILD_VERSION" ] || { echo "FAIL cargo-zigbuild $CARGO_ZIGBUILD_VERSION"; fail=1; }
  "$HOME/.cargo/bin/rustup" target list --installed --toolchain "$RUST_TOOLCHAIN" | grep -qx aarch64-unknown-linux-gnu || { echo "FAIL rust target aarch64-unknown-linux-gnu"; fail=1; }
  command -v qemu-aarch64 >/dev/null && command -v aarch64-linux-gnu-objdump >/dev/null && [ -d /usr/aarch64-linux-gnu/lib ] || { echo "FAIL aarch64 cross probe tools"; fail=1; }
  [ "$fail" = 0 ] && echo "verify OK: rustc=$RUST_TOOLCHAIN zig=$ZIGLANG_VERSION cargo-zigbuild=$CARGO_ZIGBUILD_VERSION"
  exit "$fail"
}

case "${1:-}" in
  tools)  install_tools ;;
  runner) install_runner_archive ;;
  verify) verify ;;
  *) echo "usage: $0 tools|runner|verify" >&2; exit 2 ;;
esac
