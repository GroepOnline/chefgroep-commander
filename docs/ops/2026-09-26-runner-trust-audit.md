# Commander runner trust audit and recovery design — 2026-09-26

> **Historical evidence, not current runner architecture.** All uses of
> “current” and “present” below refer to the dated audit checkpoint, not to
> today's registrations or workflow selectors. Preserve the negative trust
> findings; do not recreate the proposed pools or legacy runners to clear CI.
> The implemented routing contract is [Commander CI runners](../../deploy/ci-runners/README.md)
> and the owning `.github/workflows/*.yml` files. In particular, the current
> contract uses the existing OCI verification/build pool and a separate trusted
> publisher; the four-lane proposal below is not an instruction to provision
> four new pools. Fresh exact-head CI, group-policy readback, release identity
> and runtime acceptance remain independent evidence gates.

**Scope:** read-only recovery evidence for [#136](https://github.com/GroepOnline/chefgroep-commander/issues/136), recorded from
`origin/main@9690c95c92d9440b966a0ff302b5ae995c923945`. This document neither
starts a runner nor changes a registration, service, workflow, secret, runner
group, environment, or fleet host.

## Result (historical, 2026-09-26)

No currently registered Commander runner is admissible for a new exact-head
Commander CI run. The old `pr-isolated` label is a scheduler selector on a
shared privileged account, not an isolation boundary. The running legacy
`OnlineChefGroep/api-chefgroep.nl` listener on `bc-scan-2` is materially more
privileged and must not run Commander CI, artifact, canary, or release work.

At 2026-09-26T21:50Z, the repository API reported these Commander repository
runners, all `offline` and not busy:

| Runner                         | Extra labels           | Admission decision |
| ------------------------------ | ---------------------- | ------------------ |
| `az-spot-commander-ci`         | `pr-isolated`, `heavy` | Hold               |
| `az-spot-commander-ci-2`       | `pr-isolated`          | Hold               |
| `az-spot-commander-artifact`   | `artifact-pr`          | Hold               |
| `platform-commander-publisher` | `artifact-builder`     | Hold               |

The two ChefFactory repository listeners were also offline:
`az-authvault-cf-heavy` and `az-spot-cf-01`. The five unrelated `bc-scan-arm`
runner services are outside this audit and must remain untouched.

The current Commander PR workflow selects `[self-hosted, Linux, X64,
pr-isolated]` for its quality, Node, native, security, merge-gate, and CodeQL
PR jobs. `artifact-smoke` selects `artifact-pr`. The jobs correctly refuse
cross-repository PR heads before checkout, use read-only top-level workflow
permissions, pin actions, and set `persist-credentials: false`. Those measures
do not contain an attacker-controlled same-repository branch on a privileged
host.

Current GitHub evidence does not establish an alternative lane: CI and CodeQL
for PR #135 (`083bf3c2670b0ac32eca3154ef330e0abb38c296`) remain queued, while
its non-publishing artifact run was cancelled. `main@9690c95c92d9` also has
queued CI/CodeQL and cancelled artifact/readiness runs. These are capacity
symptoms, not successful checks.

## Shared Commander runner evidence

`deploy/ci-runners/README.md` describes the three old Commander PR slots as
directories owned by `runneradm` on one two-vCPU Spot VM. That account belongs
to `sudo`, `docker`, and `lxd`. The same document states that the host also
contains ChefFactory and Kater runners. The label `pr-isolated` therefore
cannot prevent one job from reading or influencing shared account state, using
the Docker or LXD control plane, or affecting another runner.

The current release workflow compounds the distinction that must be preserved:

- `release-artifact.yml` may build a PR artifact only on `artifact-pr`, but
  sends non-PR builds to `artifact-builder`.
- A tag activates `publish`, whose runner has `contents: write`, `id-token:
write`, and `attestations: write`.
- `graph-refresh.yml` has write permissions but is main/schedule/dispatch only.

The present repository Actions policy allows all actions and workflows and does
not require SHA pinning centrally. The source workflows happen to pin their
third-party actions; a safe runner admission must retain that source property
and must not rely on the repository setting as a compensating control.

## Legacy `bc-scan-2` audit

The current owning inventory (`chefgroep-os` `origin/main`) identifies
`bc-scan-2` as managed, `ubuntu`-SSH, generic inference/data state with a
generic GitHub runner. It records preserved data state and a maintenance-ring
requirement. Tailscale named the host `bc-scan-2.tail86a8f2.ts.net`, online at
the time of inspection. SSH read-only identity evidence matched:

| Property                       | Observed value                                                             |
| ------------------------------ | -------------------------------------------------------------------------- |
| Hostname                       | `bc-scan-2`                                                                |
| Tailscale identity             | `bc-scan-2.tail86a8f2.ts.net`                                              |
| Machine-id SHA-256             | `2172423cca0b25a3431c7a99765fed9eaaf0bda409a965d23b0e279993c8860c`         |
| Active listener                | `actions.runner.OnlineChefGroep-api-chefgroep.nl.bc-scan-2-runner.service` |
| Registered repository metadata | `OnlineChefGroep/api-chefgroep.nl`                                         |
| Listener user                  | `ubuntu`                                                                   |

The listener is enabled and running. Its service has
`NoNewPrivileges=no`, `PrivateTmp=no`, `PrivateDevices=no`,
`ProtectSystem=no`, `ProtectHome=no`, `ProtectKernelTunables=no`, and
`RestrictNamespaces=no`. The `ubuntu` account has `sudo`, `docker`, and `lxd`
membership and a `NOPASSWD` sudo rule. The Docker socket is group-readable by
`docker`. The active runner directory is mode `0755`; its `.credentials` file
is mode `0644`. A separate inactive UDO runner registration remains on disk;
it was not started or modified.

This listener has a direct host-privilege path and a persistent credential/
workspace boundary. It is therefore **not eligible** for untrusted PRs,
Commander artifact builds, release publishing, or a Commander canary. No
credential content was read. The authenticated `chef-gh` identity has no read
access to the legacy OnlineChefGroep repository or its Actions policy, so its
allowed workflows, group restriction, secrets, and GitHub-side permissions are
**unproven**, rather than assumed safe.

## Current group evidence

The GroepOnline API exposes an existing selected-repository group named
`commander-release-publisher` (id 16), with public repositories disallowed and
`restricted_to_workflows=true`; it contains one offline runner,
`commander-release-publisher` (id 4755), labelled `artifact-builder`. The
selected repository readback includes `GroepOnline/chefgroep-commander`.

That is useful architecture, but not admission evidence: the runner is offline
and this credential cannot read the group's allowed-workflow list. The same API
also reports the `company-deploy` group (id 18) as workflow restricted and
selected for Commander. That cross-product membership needs explicit owner
review before any Commander publisher is trusted; it must not become an
implicit fallback deploy lane.

The repository has only an unprotected `copilot` environment. There is no
release environment whose current protection rules can be used as publication
evidence.

## Required recovery lanes

The following is the minimum target shape. It is a design and acceptance
contract, not an infrastructure change.

| Lane                   | GitHub group and selector                                                                                                            | Host boundary                                                                                                                                                                                                | Token and output boundary                                                                                                                                                                 | Events                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| PR verification        | New selected/private group `commander-pr-ephemeral`; unique `commander-pr-ephemeral` label                                           | One job per disposable VM or ARC pod on a dedicated non-control-plane worker; runner guest has no sudo, docker, lxd, adm, hostPath, Tailscale socket, `/etc/chef`, `/srv/chef`, or persistent HOME/workspace | JIT runner config remains in controller; PR receives only the default read-only token; cache restore only; workspace, HOME, `/tmp`, processes and credentials are destroyed after the job | `pull_request` only                    |
| PR artifact            | Separate selected/private group and unique `commander-pr-artifact-ephemeral` label                                                   | Same disposable standard, but a distinct worker pool/identity from PR verification and any trusted builder                                                                                                   | May upload an explicitly untrusted, short-retention test artifact; cannot publish, attest, access packages-write, id-token-write, Docker, or release credentials                          | `pull_request` only                    |
| Release artifact build | Selected/private trusted group `commander-release-build`; no PR labels                                                               | Dedicated user and host/pool, isolated from PR workers; any privileged build backend is confined to this lane                                                                                                | Accepts only main ancestry or a validated release tag; outputs checksummed artifacts and provenance for the exact source SHA; does not publish                                            | `push` to main and validated tags only |
| Publisher              | Selected/private `commander-release-publisher` group, Commander-only membership, restricted to the exact main-ref/tag workflow paths | Dedicated account and host, no PR jobs and no Docker/LXD/sudo capability; publication should consume verified artifacts rather than build arbitrary checkout bytes                                           | `contents: write`, `attestations: write`, and `id-token: write` exist only here; add a protected release environment restricted to release tags and required reviewer policy              | Validated `v*` tag only                |

The PR and artifact labels must be unique. Neither may share `pr-isolated`,
`heavy`, `artifact-builder`, `company-deploy`, a default runner group, a VM,
a Unix account, a work directory, cache-write access, or a registration secret
with a trusted lane. A label alone is insufficient; selected group membership,
workflow restrictions, host identity, and post-job destruction are all
required.

For the publisher, GitHub group restriction must enumerate the approved
workflow files and immutable refs. The workflow itself must reject any ref that
is not a validated release tag whose commit is reachable from `origin/main`.
The release environment is a second gate, not a substitute for this check.
The publisher must verify the downloaded artifact's outer checksum, internal
manifest SHA/tree/target, binary checksum, provenance subject, and version
before a write permission is used. Release build and publication must never
execute a mutable PR checkout.

## Admission evidence required before routing a job

1. Read back the exact group id, selected repository set, public-repository
   setting, allowed workflow paths/refs, runner labels, and runner status from
   GitHub using an org credential that can read all of them.
2. Inspect the newly provisioned runner from its declared host after verifying
   Tailscale/SSH identity. Prove unique unprivileged uid, empty privilege-group
   membership, hardened service/pod settings, absence of Docker/LXD/Tailscale
   control sockets and host secret paths, and no runner credential readable in
   the job guest. Do not inspect or print credential values.
3. Run a disposable negative-admission PR fixture. It must show that the guest
   cannot reach those sockets/paths, cannot use sudo, cannot retain a marker
   into the next job, and has no write-capable GitHub token. Record booleans and
   digests only.
4. Run the normal Commander gates on one PR SHA: quality, Node, native,
   security, PR artifact smoke, CodeQL, and `merge-gate`. Every required check
   must finish successfully on that exact SHA. A queued, skipped, cancelled, or
   older-SHA result does not qualify.
5. For the release builder and publisher, use a separate tag rehearsal with
   publication disabled or an isolated test release target. Prove the exact
   source/artifact/version binding and that the publisher rejects a wrong SHA,
   version, artifact digest, ref, workflow, and group membership.
6. Preserve the old runners, recovery branches, worktrees, and archives until
   new-lane evidence and an explicit retirement decision exist. Do not start
   them to obtain that evidence.

## Canary planning evidence

`bc-scan-2` is currently Tailscale/SSH-verified by the identity above. This is
only reachability and identity evidence for a later canary plan. Its data-state
role, active privileged legacy listener, and lack of a dedicated Commander
runtime boundary mean it is **not yet an admitted canary target**. Any later
canary requires a separately reviewed isolated account/port/state directory,
an immutable release artifact matching the source SHA, rollback proof, and
fresh host-health evidence. This audit performs no deployment or service
change.

## Status

**Locally verified:** workflow selectors and permissions, GitHub runner/group
metadata, owning inventory, Tailnet identity, and read-only `bc-scan-2`
service/runner metadata.

**CI confirmed:** none for `main@9690c95c92d9` or PR #135's current SHA; the
required jobs are queued, cancelled, or unavailable.

**Unproven/blocking:** safe disposable runner capacity; readable allowed-workflow
policy for group 16; legacy OnlineChefGroep GitHub policy; protected release
environment; negative-admission canary; exact-SHA Commander CI; and any canary
or release deployment.
