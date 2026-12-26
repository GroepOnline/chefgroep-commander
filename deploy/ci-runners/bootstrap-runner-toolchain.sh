#!/usr/bin/env bash
# Shared Commander release/CI toolchain provisioning. No runner registration or cloud-host logic.
set -euo pipefail

RUNNER_VERSION="2.337.0"
RUNNER_SHA256="70920811a4f8ad4328818682bca5c6469c1c942fab52448868071d0063816613"
RUSTUP_INIT_VERSION="1.29.4"
RUSTUP_INIT_SHA256="dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13"
UV_VERSION="0.14.0"
UV_SHA256="5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9"
RUST_TOOLCHAIN="1.98.0"
ZIGLANG_VERSION="0.16.0"
ZIG_ARCHIVE_SHA256="70e49664a74374b48b51e6f3fdfbf437f6395d42509050588bd49abe52ba3d00"
CARGO_ZIGBUILD_VERSION="0.23.4"
RUNNER_ROOT="$HOME/actions-runners"
TMP_DIRS=()

cleanup_tmp_dirs() {
  local dir
  if [ "${#TMP_DIRS[@]}" -gt 0 ]; then
    for dir in "${TMP_DIRS[@]}"; do
      [ -n "$dir" ] && rm -rf "$dir"
    done
  fi
}
trap 'cleanup_tmp_dirs' EXIT

fetch_verified() {
  local url="$1" output="$2" sha256="$3"
  curl --retry 4 --retry-max-time 180 --retry-all-errors --connect-timeout 15 --max-time 180 -fsSL "$url" -o "$output"
  if ! printf '%s  %s\n' "$sha256" "$output" | sha256sum --check --status; then
    rm -f "$output"
    echo "SHA-256 verification failed for $url" >&2
    return 1
  fi
}

install_system_deps() {
  local need=()
  command -v git >/dev/null        || need+=(git)
  command -v jq >/dev/null         || need+=(jq)
  command -v shellcheck >/dev/null || need+=(shellcheck)
  command -v xz >/dev/null         || need+=(xz-utils)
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
    local tmp
    tmp="$(mktemp --suffix=.tar.gz "$RUNNER_ROOT/.actions-runner.XXXXXX")"
    fetch_verified \
      "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-linux-x64-$RUNNER_VERSION.tar.gz" \
      "$tmp" \
      "$RUNNER_SHA256"
    mv "$tmp" "$tarball"
  fi
}

install_rustup_verified() {
  local tmp
  tmp="$(mktemp -d)"
  TMP_DIRS+=("$tmp")
  fetch_verified \
    "https://static.rust-lang.org/rustup/archive/$RUSTUP_INIT_VERSION/x86_64-unknown-linux-gnu/rustup-init" \
    "$tmp/rustup-init" \
    "$RUSTUP_INIT_SHA256"
  chmod 0755 "$tmp/rustup-init"
  "$tmp/rustup-init" -y --default-toolchain "$RUST_TOOLCHAIN" --profile minimal
}

install_uv_verified() {
  local tmp archive="uv-x86_64-unknown-linux-gnu.tar.gz"
  tmp="$(mktemp -d)"
  TMP_DIRS+=("$tmp")
  fetch_verified \
    "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/$archive" \
    "$tmp/$archive" \
    "$UV_SHA256"
  tar -xzf "$tmp/$archive" -C "$tmp"
  mkdir -p "$HOME/.local/bin"
  install -m 0755 "$tmp/uv-x86_64-unknown-linux-gnu/uv" "$HOME/.local/bin/uv"
  install -m 0755 "$tmp/uv-x86_64-unknown-linux-gnu/uvx" "$HOME/.local/bin/uvx"
}

install_zig_verified() {
  local target_dir="$HOME/.local/share/zig-$ZIGLANG_VERSION"
  if [ -x "$HOME/.local/bin/zig" ] && [ "$("$HOME/.local/bin/zig" version 2>/dev/null || true)" = "$ZIGLANG_VERSION" ]; then
    return 0
  fi
  local tmp archive="zig-x86_64-linux-$ZIGLANG_VERSION.tar.xz"
  tmp="$(mktemp -d)"
  TMP_DIRS+=("$tmp")
  fetch_verified \
    "https://ziglang.org/download/$ZIGLANG_VERSION/$archive" \
    "$tmp/$archive" \
    "$ZIG_ARCHIVE_SHA256"
  tar -xJf "$tmp/$archive" -C "$tmp"
  mkdir -p "$HOME/.local/share" "$HOME/.local/bin"
  rm -rf "$target_dir"
  mv "$tmp/zig-x86_64-linux-$ZIGLANG_VERSION" "$target_dir"
  ln -sfn "$target_dir/zig" "$HOME/.local/bin/zig"
}

install_tools() {
  install_system_deps
  # rustup with the pinned toolchain (ci.yml asserts $HOME/.cargo/bin).
  if [ ! -x "$HOME/.cargo/bin/rustup" ]; then
    install_rustup_verified
  fi
  "$HOME/.cargo/bin/rustup" toolchain install "$RUST_TOOLCHAIN" --profile minimal
  "$HOME/.cargo/bin/rustup" toolchain list | grep -F "$RUST_TOOLCHAIN-"
  "$HOME/.cargo/bin/rustup" target add --toolchain "$RUST_TOOLCHAIN" aarch64-unknown-linux-gnu

  # uv (SHA-256 verified official release archive, user-local).
  if ! command -v uv >/dev/null && [ ! -x "$HOME/.local/bin/uv" ]; then
    install_uv_verified
  fi

  # zig (SHA-256 verified official release archive, user-local).
  install_zig_verified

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
