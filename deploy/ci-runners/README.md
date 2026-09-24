# az-spot-commander CI runners

SECURITY AND CAPACITY HOLD (observed 2026-09-24): the three Commander runners
share one 2-vCPU Spot VM with the ChefFactory and kater runners. All five
runner directories are owned by `runneradm`, which has `sudo`, `docker` and
`lxd` group membership. The `pr-isolated` GitHub label is only a scheduling
selector, **not an operating-system or repository security boundary**.
The live directories and credential files have been restricted to mode 0700
and 0600, and the bootstrap enforces those permissions on registration. This
prevents other Unix users reading them but does **not** isolate runners that
still share `runneradm`, nor does it undo exposure to previous jobs. Do not
run untrusted third-party PR code on the shared host. Migrate the PR workers
to a dedicated, disposable host without privileged groups; keep artifact and
trusted release publication on separate trust lanes. Isolate or retire the
other same-UID runners before treating this machine as hardened. An Azure
Spot quota of three low-priority cores (two already consumed) currently
prevents adding another two-core Spot VM without an approved increase.
The CI, CodeQL, and artifact workflows refuse fork PR jobs on the shared host;
`merge-gate` fails if mandatory jobs are skipped. This is only a temporary
defense against ordinary fork events: it is **not** safe to run attacker-modified
workflow files or untrusted same-repo branches on a root-capable runner.
GitHub-side approval and a dedicated disposable VM remain necessary.

The three repo runners for this repository run on the Azure spot VM
`az-spot-runner-01` (`rg-gh-runners-weu`, West Europe, `Standard_E2as_v7`,
eviction policy `Deallocate`) as user `runneradm`, managed by plain
`svc.sh` systemd units (no memory drop-ins; the cf/kater runners on the same
VM carry `MemoryMax=12G` drop-ins). VM facts and cost are recorded in
`~/Overleg/infra/2026-09-22-runners-handoff.md`.

| Runner | Labels (beyond self-hosted,Linux,X64) |
| --- | --- |
| `az-spot-commander-ci` | `pr-isolated`, `heavy` |
| `az-spot-commander-ci-2` | `pr-isolated` |
| `az-spot-commander-artifact` | `artifact-pr` |

Toolchain pins are asserted by CI jobs in `.github/workflows/ci.yml` and
must match `bootstrap-az-spot-runner.sh`:

- rustup toolchain `1.98.0` (`rust-toolchain.toml`)
- zig `0.16.0` via `uv tool install ziglang==0.16.0`
- `cargo-zigbuild` `0.23.4`
- Actions runner `2.337.0` (sha256 in the bootstrap)
- Node 22.x system-wide; job-level node comes from `actions/setup-node`
- `actionlint`/`gitleaks`/`zizmor` are installed per job by
  `scripts/ci/install-ci-tool.sh`, never baked into the image

## Trusted publisher (`artifact-builder`)

Tag publishing and `main` artifact builds route to `artifact-builder`. That
label lives only on `platform-commander-publisher`, on the platform VM
`chef-platform-az-01` (`rg-chef-platform-weu`, West Europe, regular
`Standard_D2as_v5`). The VM runs no pull-request runners, has an NSG without
inbound rules and is not on the tailnet; it is managed only through Azure
run-command. The runner user `ghr-publisher` has no sudo but is in `docker`,
because the x86_64 release leg builds inside the pinned Rust image.

```bash
deploy/ci-runners/provision-platform-publisher.sh
```

The wrapper streams `bootstrap-platform-publisher.sh` plus
`bootstrap-az-spot-runner.sh` as one managed run-command and passes the
registration token only as a protected parameter. Rerunning it is idempotent:
an existing registration is kept and the service is only started if stopped.

Residual risk: a repository runner accepts any workflow in this repository
that names its label. Restricting it to `main` and tags needs an org runner
group with workflow restrictions, which requires org-admin rights.

## Provisioning / repair

From the laptop (requires `chef-gh` with repo admin):

```bash
deploy/ci-runners/register-az-spot-commander-runners.sh            # all slots
deploy/ci-runners/register-az-spot-commander-runners.sh az-spot-commander-ci
```

Run `bootstrap-az-spot-runner.sh tools` on the approved VM separately before
registering any slots; the laptop wrapper registers/starts runners but does
**not** install or verify the toolchain. Registration is a privileged live
infrastructure step, never part of a source-only test.

The wrapper validates slot names before minting a short-lived registration
token and streams that credential on SSH stdin, not in process arguments.
Initial registration uses `--replace` so stale offline registrations are
retaken, not duplicated. A registered runner missing its `.service` marker
gets its system service installed without registering again. Toolchain
packages, service installation, and startup use noninteractive `sudo -n`; the
service runs as the invoking runner user. A missing or unverified runner
tarball stops registration before extract. Missing sudo authority or a failed
startup stops provisioning.

Toolchain-only check on the VM:

```bash
ssh -i ~/.ssh/id_az_runner runneradm@100.86.238.72 'bash -s' \
  < deploy/ci-runners/bootstrap-az-spot-runner.sh verify
```

## Spot eviction recovery

Deallocate keeps the OS disk, so a stopped VM only needs a start; the
systemd runner units come up with the guest boot:

```bash
az vm start -g rg-gh-runners-weu -n az-spot-runner-01
```

A start can fail while spot capacity is unavailable; retry until it
succeeds. Runner registrations survive the restart — do not delete them
from GitHub when a runner shows offline after an eviction.

Self-healing: the Logic App `az-spot-runner-autostart` (same resource
group, system-assigned managed identity with Virtual Machine Contributor
on this VM only) calls the idempotent Start API every 15 minutes, so an
eviction is repaired automatically once capacity returns. Manual `az vm
start` remains the fallback for immediate recovery.
