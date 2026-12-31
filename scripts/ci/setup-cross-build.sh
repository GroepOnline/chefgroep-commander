#!/usr/bin/env bash
# Provision cross-compile (llvm-objdump) and foreign-arch probe (qemu-user + arm64 sysroot)
# toolchains rootless into RUNNER_TEMP on the ephemeral OCI build pool.
set -euo pipefail

mode="${1:-}"
case "$mode" in
  toolchain)
    target="${2:?usage: setup-cross-build.sh toolchain <rust-target>}"
    rustup target add "$target"
    rustup component add llvm-tools-preview
    toolchain_root="$(rustc --print sysroot)"
    llvm_objdump="$(find "$toolchain_root" -type f -name llvm-objdump -print -quit)"
    [[ -n "$llvm_objdump" ]] || { echo "llvm-objdump not found under $toolchain_root" >&2; exit 1; }
    shim_dir="$RUNNER_TEMP/crossbin"
    mkdir -p "$shim_dir"
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$llvm_objdump" > "$shim_dir/aarch64-linux-gnu-objdump"
    chmod +x "$shim_dir/aarch64-linux-gnu-objdump"
    echo "$shim_dir" >> "$GITHUB_PATH"
    "$shim_dir/aarch64-linux-gnu-objdump" --version | head -1
    ;;
  probe)
    prefix="$RUNNER_TEMP/cross-probe"
    mkdir -p "$prefix/bin" "$prefix/sysroot"
    fetch_deb() {
      local url="$1" expected_sha="$2" file
      file="$prefix/$(basename "$url")"
      curl -fsSL --retry 3 -o "$file" "$url"
      echo "$expected_sha  $file" | sha256sum -c -
      dpkg -x "$file" "$prefix/sysroot"
      rm -f "$file"
    }
    base="https://deb.debian.org/debian"
    fetch_deb "$base/pool/main/q/qemu/qemu-user-static_7.2+dfsg-7+deb12u18+b3_amd64.deb" \
      c3e3ba2bd87f8c5b9a5da5ef21b5a3b82d7c63b89dd448d9ddaa4eabc5b6e402
    fetch_deb "$base/pool/main/c/cross-toolchain-base/libc6-arm64-cross_2.36-8cross1_all.deb" \
      91936cbbee75771c360ed16513f6e734a25ca5517fe7c3e13dfd7835d7553186
    fetch_deb "$base/pool/main/g/gcc-12-cross/libgcc-s1-arm64-cross_12.2.0-14cross1_all.deb" \
      af1e686fc6a416228222e7bfb68317dd2fa2685236301ae29141fc6108a66cac
    ln -s "$prefix/sysroot/usr/bin/qemu-aarch64-static" "$prefix/bin/qemu-aarch64"
    "$prefix/bin/qemu-aarch64" --version | head -1
    [[ -f "$prefix/sysroot/usr/aarch64-linux-gnu/lib/ld-linux-aarch64.so.1" ]] || {
      echo "arm64 loader missing from extracted sysroot" >&2
      exit 1
    }
    echo "$prefix/bin" >> "$GITHUB_PATH"
    echo "COMMANDER_NATIVE_CROSS_SYSROOT=$prefix/sysroot/usr/aarch64-linux-gnu" >> "$GITHUB_ENV"
    ;;
  *)
    echo "usage: setup-cross-build.sh <toolchain <target>|probe>" >&2
    exit 2
    ;;
esac
