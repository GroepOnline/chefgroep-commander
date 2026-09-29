# shellcheck shell=bash
# Sourced by the native builder and installer. Probes a binary built for a Rust
# target triple on this host; a foreign architecture runs under qemu-user with
# the Debian cross sysroot and fails closed (127) when either is missing.

host_native_arch() {
  case "$(uname -s):$(uname -m)" in
    Linux:x86_64) echo x86_64;;
    Linux:aarch64|Linux:arm64) echo aarch64;;
    *) return 1;;
  esac
}

native_target_arch() {
  case "$1" in
    x86_64-unknown-linux-gnu) echo x86_64;;
    aarch64-unknown-linux-gnu) echo aarch64;;
    *) return 1;;
  esac
}

native_exec() {
  local target="$1" arch host sysroot
  shift
  arch="$(native_target_arch "$target")" || { echo "unsupported native target: $target" >&2; return 127; }
  host="$(host_native_arch)" || { echo "unsupported native host: $(uname -s)/$(uname -m)" >&2; return 127; }
  if [[ "$arch" == "$host" ]]; then
    "$@"
    return
  fi
  command -v "qemu-$arch" >/dev/null 2>&1 || { echo "qemu-$arch is required to probe $target on $host" >&2; return 127; }
  # Rootless runners provision the foreign sysroot outside /usr; the default
  # keeps the historical installed location. Missing either fails closed (127).
  sysroot="${COMMANDER_NATIVE_CROSS_SYSROOT:-/usr/$arch-linux-gnu}"
  [[ -d "$sysroot/lib" ]] || { echo "$sysroot sysroot is required to probe $target on $host" >&2; return 127; }
  "qemu-$arch" -L "$sysroot" "$@"
}

native_objdump() {
  local arch host
  arch="$(native_target_arch "$1")" || return 1
  host="$(host_native_arch)" || return 1
  if [[ "$arch" == "$host" ]]; then echo objdump; else echo "$arch-linux-gnu-objdump"; fi
}
