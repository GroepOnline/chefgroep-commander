# ADR-0022: Rootless release publisher on BC edge

Status: Accepted for implementation (Joep authorized BC-host migration on 2026-10-11).

## Context

The dedicated Azure publisher VM is deallocated in a disabled subscription;
starting it fails with `ReadOnlyDisabledSubscription`. Joep authorized moving
publication to an existing BC server, suggesting edge or ARM. Read-only probes
found `bc-edge-1` has ARM64, one CPU, 8 GiB RAM and 24 GiB free disk, no GitHub
runner services, and low load. `bc-scan-arm` already hosts five other runners;
the x64 `bc-scan-1` has only 1 GiB RAM and about 410 MiB available.

Edge already serves company traffic and vendor Desktop Commander. It is a
shared trusted host, not the previous dedicated-VM security boundary. A
rootful Docker group would grant release jobs host-root authority and is not
an acceptable migration on this host.

## Decision

- Place one Commander publisher on `bc-edge-1`, with a new dedicated account,
  private home/workspace and no sudo, Docker, LXD or other privileged groups.
- Run Docker rootless for that account, on its owner-only Unix socket. No
  system Docker daemon or public Docker API is introduced. Preserve existing
  services and their configuration; do not restart vendor Desktop Commander.
- Keep root-owned service configuration under `/etc/chefgroep-commander-publisher`.
  Perform every write, extraction and permission change in the publisher-home
  descendants as the publisher UID. Root must never follow user-managed home
  paths for redirection or recursive ownership changes during reconciliation.
- Constrain the publisher account's runner and Docker processes with a shared
  CPU/memory/task budget. Keep PR verification and all native builds on the
  existing disposable OCI pool; this host receives only trusted main workflows.
- Retain `commander-release-publisher` as a selected, Commander-only group.
  Restrict it to the main release workflow and its secretless admission smoke.
  Use ARM64 and a specific rootless-publisher label, never generic PR labels.
- Download and reverify the exact dispatch run's independently built tarballs
  as before. No source rebuild, replacement semver image, mutable tag or
  local-publication bypass is allowed.
- Validate both image architectures before any registry push. ARM64 executes
  natively; AMD64 executes through a checksum-pinned Debian static QEMU with the
  required `binfmt_misc` fix-binary registration. Record the publisher's host
  architecture and emulated AMD64 probe separately from native AMD64 artifact
  execution on the OCI lane. Fail closed when either image probe fails.
- Record and verify runner/group/host identity before publication, then retire
  the offline Azure runner registration. Leave the deallocated Azure VM alone.

## Consequences and acceptance

The account and rootless daemon reduce privileges, but share the host kernel
and trust the host administrators and existing privileged services. They do
not reproduce dedicated-VM isolation. This placement is the user-authorized
tradeoff; it does not authorize untrusted jobs, Brain/state access, fleet
cutover or retirement of another service.

Acceptance requires live proof of the dedicated UID and private directories,
absence of privilege-group/rootful-socket access, rootless Docker and resource
limits, group restrictions and ARM64 labels, unchanged existing service state,
secretless admission, both container probes and exact artifact identities.
The main release still needs all required CI gates, a reviewed merge SHA,
annotated matching version tag and explicit trusted publication dispatch.

Ubuntu Noble's QEMU 8.2 reproduced upstream issue #2168 (`open_self_maps_2`,
internal SIGSEGV at address 0x20) with the pinned AMD64 Node image. Both
`--jitless` and an unconfined seccomp diagnostic reproduced it. The fix uses
QEMU 10.0.2 from Debian Bookworm Backports: verify the package checksum,
extract only its static ARM64-host x86_64 emulator, verify that binary's
checksum, and install it in owned libexec. No Debian APT repository or foreign
package dependencies are installed. An `/etc/binfmt.d/qemu-x86_64.conf`
override selects it across boots; reconcile only that kernel entry, without
restarting the global binfmt service. Keep the default container seccomp/JIT
configuration for acceptance.

Sources: [Docker rootless mode](https://docs.docker.com/engine/security/rootless/),
[rootless systemd and limits](https://docs.docker.com/engine/security/rootless/tips/),
[multi-platform emulation](https://docs.docker.com/build/building/multi-platform/),
[QEMU issue 2168](https://gitlab.com/qemu-project/qemu/-/work_items/2168),
[upstream mmap-lock fix](https://lists.nongnu.org/archive/html/qemu-devel/2024-10/msg02535.html),
[Debian static emulator package](https://packages.debian.org/bookworm-backports/arm64/qemu-user).
