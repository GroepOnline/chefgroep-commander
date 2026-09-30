# ADR-0019: Cross-built aarch64 release artifacts

Status: accepted
Date: 2026-09-24

## Context

The current Commander execution hosts (`bc-scan-arm`, `bc-scan-2`) are ARM64.
Releases shipped only `x86_64-unknown-linux-gnu`, so those hosts ran the
compatibility source tree without `commanderd`. The repository has no ARM64
runner: the registered runners are the X64 `az-spot-commander-*` slots on
`az-spot-runner-01`. `bc-scan-arm` carries protected Brain state and
`bc-scan-2` UDO data, so neither may host CI that executes repository code.
The runner placement dossier (Notion, 2026-09-17) requires restoring existing
capacity before adding hosts and a separate cost approval per new workload.

## Decision

Every release target is a matrix entry in `release-artifact.yml` and listed in
`publish.env.RELEASE_TARGETS`. `aarch64-unknown-linux-gnu` is cross-built on the
X64 runner with the pinned Zig backend (Rust 1.98.0, Zig 0.16.0,
cargo-zigbuild 0.23.4, glibc floor 2.36) for pull requests, main and tags.
The x86-64 entry keeps its existing routing: Zig on pull requests, the pinned
container on trusted builds.

`deploy/linux/native-exec.sh` is the single probe path. Same-architecture
binaries execute directly. A foreign target runs under `qemu-<arch> -L
/usr/<arch>-linux-gnu` and fails closed (127) when qemu or the Debian cross
sysroot is missing. The builder's startup smoke and glibc scan
(`<arch>-linux-gnu-objdump -T`) use it.

`install-artifact.sh --verify-target=TRIPLE` verifies an artifact built for
another architecture. It is dry-run only: combining it with `--apply`,
`--activate`, `--start` or `--restart` exits 2. It skips the host glibc
comparison, because the build already enforces the floor and the probe loads
the cross sysroot. All hash, manifest, provenance and member checks still run.

The publisher requires exactly one verified artifact per configured target and
publishes all of them or none. The updater selects the tarball for the host
architecture and refuses to guess when no match or several matches exist.

`bootstrap-az-spot-runner.sh` installs `qemu-user`,
`binutils-aarch64-linux-gnu`, `libc6-arm64-cross` and the Rust aarch64 target,
and `verify` fails without them.

## Consequences

- Emulated startup is weaker evidence than native execution. The first native
  proof of an aarch64 artifact is the canary installation on `bc-scan-arm`,
  which runs the installer without `--verify-target`, so the host target and
  glibc checks apply. It uses an isolated user and ports and does not touch the
  Brain services.
- Both legs share the single `artifact-pr` slot, so PR artifact time roughly
  doubles until capacity is added.
- Trusted builds and publishing still route to `artifact-builder`, which has no
  registered runner (the AWS builder is absent from the tailnet). Tag
  publication stays blocked until that builder is restored or replaced under
  the placement dossier. The cross lane does not change this, and no
  PR-reachable runner may take the `artifact-builder` label.
- A native ARM64 builder can replace the cross leg later by changing the
  entry's runner label. The artifact contract does not change.
