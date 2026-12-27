# Commander CI runners

The legacy Azure Spot repo-scoped runners (`az-spot-commander-ci`,
`az-spot-commander-ci-2`, and `az-spot-commander-artifact`) are retired.
Their GitHub runner registrations were removed on 2026-09-30. Do not recreate
those slots or route workflows to `pr-isolated`, `heavy`, or `artifact-pr`.

General Commander CI is routed through the isolated OCI ARC scale set:

```yaml
runs-on:
  group: commander-ci-ephemeral
  labels: commander-ci-oci
```

`.github/workflows/oci-arc-admission-smoke.yml` is the admission/security
smoke for that pool. It verifies an ephemeral Linux/X64 worker without Docker,
Chef host state, Kubernetes service-account credentials, or private control
plane reachability.

## Canonical workflow routing

This table describes source configuration, not live capacity or admission proof.
The workflow files own selectors and permissions; ChefFactory owns the existing
OCI/ARC infrastructure. A queued job is not a reason to recreate retired hosts,
add another coordinator, or silently borrow a different product's runner group.
The only admitted exception is the explicit shared OCI fallback below; eligible
workflows route to it when `COMMANDER_CI_RUNNER_GROUP` is set or `inputs.runner_group`
is selected on `workflow_dispatch`.

| Jobs / workflow                                      | Runner group / label                                                                                        | Trust and output boundary                                                                                                                                             |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`, `codeql.yml`                               | `vars.COMMANDER_CI_RUNNER_GROUP` (default `commander-ci-ephemeral` / `commander-ci-oci`, fallback `chefgroep-ci-ephemeral` / `chefgroep-ci-oci`) | Disposable verification; PR heads must belong to this repository. No release publication authority. |
| `release.yml` readiness                              | `vars.COMMANDER_CI_RUNNER_GROUP` (default `commander-ci-ephemeral` / `commander-ci-oci`, fallback `chefgroep-ci-ephemeral` / `chefgroep-ci-oci`) | Readiness checks, not a deployment or publication. |
| `graph-refresh.yml`                                  | `vars.COMMANDER_CI_RUNNER_GROUP` (default `commander-ci-ephemeral` / `commander-ci-oci`, fallback `chefgroep-ci-ephemeral` / `chefgroep-ci-oci`) | Main/schedule/dispatch automation with repository write permissions; never a PR event. Not release authority. |
| `release-publication-probe.yml` (`unit`, `publication`) | `vars.COMMANDER_CI_RUNNER_GROUP` (default `commander-ci-ephemeral` / `commander-ci-oci`, fallback `chefgroep-ci-ephemeral` / `chefgroep-ci-oci`) | Read-only publication evidence and focused collector tests on disposable OCI worker; no build, fleet or publisher authority. |
| `ci-failure-ledger.yml` (`record`)                   | `vars.COMMANDER_CI_RUNNER_GROUP` (default `commander-ci-ephemeral` / `commander-ci-oci`, fallback `chefgroep-ci-ephemeral` / `chefgroep-ci-oci`) | Default-branch failure classification and hourly backfill; never checks out untrusted PR heads. |
| `labels.yml` (`sync`)                                | `vars.COMMANDER_CI_RUNNER_GROUP` (default `commander-ci-ephemeral` / `commander-ci-oci`, fallback `chefgroep-ci-ephemeral` / `chefgroep-ci-oci`) | Default-branch label synchronization; never a PR event. |
| `release-artifact.yml` (`preflight`)                 | `vars.COMMANDER_CI_RUNNER_GROUP` (default `commander-ci-ephemeral` / `commander-ci-oci`, fallback `chefgroep-ci-ephemeral` / `chefgroep-ci-oci`) | Explicit dispatch tag/source admission before both repeat-build checks. |
| `oci-arc-admission-smoke.yml` (`admission-smoke`)    | Pinned: `commander-ci-ephemeral` / `commander-ci-oci` (allowlisted exception)                               | Intentionally probes the dedicated Commander OCI pool and asserts `commander-ci-oci-*` runner identity. |
| `release-artifact.yml` (`build`, both targets)       | Pinned: `commander-ci-ephemeral` / `commander-ci-oci` (allowlisted exception)                               | Requires the pinned Rust, Zig, and `cargo-zigbuild` toolchain absent from the shared generic OCI image. Build success is not publisher admission or provenance acceptance. |
| `release-artifact.yml` publish, publisher smoke      | Pinned: `commander-release-publisher` / `self-hosted, Linux, ARM64, artifact-builder, commander-publisher-rootless` | Trusted rootless account on BC edge. Publish is an explicit `workflow_dispatch` from `main` with an existing `release_tag`; blank manual dispatch remains build-only. |

All eligible operational and verification workflows (`ci.yml`, `codeql.yml`,
`release.yml`, `graph-refresh.yml`, `release-publication-probe.yml`,
`ci-failure-ledger.yml`, `labels.yml`, and `release-artifact.yml` `preflight`)
default to the dedicated group and honor `vars.COMMANDER_CI_RUNNER_GROUP` (plus
`workflow_dispatch` `inputs.runner_group`). `tests/ci/runner-fallback.test.mjs`
enforces this across `.github/workflows/*.yml` and fails on any unallowlisted
hardcoded `commander-ci-ephemeral` or `commander-ci-oci` selector.

Admission checks the exact PR head or complete push range. Docs-only PRs and
main pushes produce the required `merge-gate` and `node-compat` receipts without
the heavy matrix; missing history and source-to-docs renames retain the code
lane. Code admission checks synchronized versions and existing tag ownership
before quality/security. Those cheap gates precede full Node, Rust and native
artifact work. Both supported Node versions remain required.

Security admission validates public registry provenance before either npm audit,
so a future private/file dependency cannot silently disclose its name or version.
Its isolated npm 12.2.3 auditor has no whole-project Quick Audit fallback; the
Node 22 runtime and minimum-version compatibility installations remain unchanged.
Both dependency trees retain the high/critical advisory gate. The obsolete private
braces patch was retired after its upstream advisory was withdrawn; the official
registry version and integrity stay pinned in the lockfile.

CodeQL runs on source events, with the same path filter on PRs and main; label
and body edits do not rerun unchanged analysis. UI screenshot evidence still
reacts to body corrections, but excludes trees its reusable classifier ignores
and cancels superseded runs. Release builds run only on explicit dispatch,
preserving independent dual-architecture reproducibility and publisher isolation.

Canonical source/native/build gates do not select GitHub-hosted, Blacksmith, or
the retired Azure Spot CI labels. The publication evidence probe runs isolated on the OCI pool.
`self-hosted` remains intentional in the trusted publisher selector; it is not permission
to reuse a legacy PR host. Auth and ChefFactory have their own workflow/group contracts and
may not silently fall back to the Commander pool. Group membership, selected repositories
and allowed workflow refs require fresh authorized GitHub readback, not inference from labels.

## Admitted shared OCI fallback

`commander-ci-ephemeral` is the default selector. On 2026-10-21 this repository
was admitted to the shared organization-level `chefgroep-ci-ephemeral` group,
which is backed by the ChefGroep-owned OCI ephemeral fleet. This is an
operator-selected fallback for a proven queue incident on the dedicated lane.
It does not use GitHub-hosted minutes, Blacksmith, Azure Spot or a persistent
publisher.

For a merge gate, set the repository variable before the pull-request run:

```sh
gh variable set COMMANDER_CI_RUNNER_GROUP \
  --body chefgroep-ci-ephemeral \
  --repo GroepOnline/chefgroep-commander
```

`ci.yml`, `codeql.yml`, `release.yml`, `graph-refresh.yml`,
`release-publication-probe.yml`, `ci-failure-ledger.yml`, `labels.yml`, and
`release-artifact.yml` (`preflight`) resolve the group as
`inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP || commander-ci-ephemeral`
and derive the `chefgroep-ci-oci` label from the same value. Setting
`COMMANDER_CI_RUNNER_GROUP=chefgroep-ci-ephemeral` therefore routes both PR
merge-gate runs and operational `main`/scheduled/`workflow_run` workflows to the
admitted shared OCI fallback. Unset the variable (or set it back to
`commander-ci-ephemeral`) to return to the dedicated lane. Job names and branch
protection are unchanged.

Allowlisted pool-pinned exceptions that intentionally ignore
`vars.COMMANDER_CI_RUNNER_GROUP`:

- `oci-arc-admission-smoke.yml` (`admission-smoke`): pinned to
  `commander-ci-ephemeral` / `commander-ci-oci` because it probes dedicated
  Commander pool admission directly.
- `release-artifact.yml` (`build`): pinned to `commander-ci-ephemeral` /
  `commander-ci-oci` because the shared `chefgroep-ci-oci` image does not ship
  the pinned Rust, Zig, and `cargo-zigbuild` versions.
- `release-artifact.yml` (`publish`) and `release-publisher-smoke.yml`
  (`admission`): pinned to `commander-release-publisher`.

For a one-off exact-head execution that must not wait for the next PR event:

```sh
scripts/ci/dispatch-oci-fallback.sh <branch>
```

That dispatches `ci.yml` and `codeql.yml` with
`runner_group=chefgroep-ci-ephemeral`. Treat it as run evidence: a
`workflow_dispatch` check suite may not replace the pull-request check rollup,
so the repository variable is the merge-gate path. The fallback group is still
ephemeral Linux/X64 OCI compute; it is not a release or publisher lane.

## Legacy runner boundaries and decommissioned hosts

In accordance with issues [#108](https://github.com/GroepOnline/chefgroep-commander/issues/108) and [#192](https://github.com/GroepOnline/chefgroep-commander/issues/192):

- **`weg54` (operator workstation)**: Permanently decommissioned from CI runner duties. 0 GitHub Actions runner registrations exist on `weg54`. All PR execution runs on disposable OCI ARC compute.
- **`bc-scan-2` (legacy runner)**: Runner registrations decommissioned and barred from Commander PR execution. PR code never runs under privileged root/docker/sudo contexts.
- **`tailscale-gitops` (edge runner)**: Kept strictly out of PR execution; restricted solely to internal operations.
- **Azure Spot runner lanes (`az-spot-commander-*`)**: Registrations removed 2026-09-30; labels `pr-isolated`, `heavy`, `artifact-pr` retired.

## Consolidation and acceptance order

1. Converge active PRs on current `main`; after every head change, require new
   exact-head CI, CodeQL and substantive source/security review before merging.
2. Consolidate canonical source and only then retire overlapping source branches.
   Do not revive superseded implementations merely to reduce the open-PR count.
3. Prove Auth integration CI separately from Auth production/release identity.
4. Close the owning Factory runner/trust gates before retiring historical infra,
   workflows or registrations. Never weaken fail-closed release gates for queues.
5. Bind release identity/provenance to the immutable artifact, verify the installed
   Commander runtime, then run an authenticated external `/mcp` canary.
6. Prove the first-party app attached and used in an ordinary ChatGPT conversation
   before closing [#55](https://github.com/GroepOnline/chefgroep-commander/issues/55).

Source-green → exact-head CI-green → merge → release identity/provenance →
installed runtime → authenticated external canary → real ChatGPT App use are
distinct gates. See [release](../../docs/RELEASE.md),
[canary](../../docs/CANARY.md) and [ChatGPT App](../../docs/CHATGPT-APP.md).
The [2026-09-26 audit](../../docs/ops/2026-09-26-runner-trust-audit.md) is retained
as historical negative-admission evidence, not as today's deployment plan.

## Shared toolchain

`bootstrap-runner-toolchain.sh` contains only the pinned build toolchain used
by trusted release infrastructure. It has no GitHub runner registration path
and no Azure Spot slot names.

## Trusted publisher

The trusted publisher runs as `ghr-commander-publisher` on ARM64 `bc-edge-1`,
using its own rootless Docker socket, private home and bounded user slice.
The admission smoke can reclaim only unused private builder cache older than
one hour, retaining 256 MB. The previous 24-hour/2-GB policy reclaimed nothing
from the measured 806.6-MB cache and left the 4-GiB baseline guard blocked.
Identity, socket, no-active-container and free-space checks remain mandatory;
normal publication does not prune images, containers or volumes.
The 4-GiB smoke baseline does not admit a cold dual-image release. Publication
requires at least 8 GiB on the actual Docker-root and runner-temp filesystems
before registry authentication, then rechecks at least 4 GiB before each image
build and 1 GiB before the first registry write on Docker-root, artifact and
build-context filesystems. One cold architecture consumed about 3 GiB; 8 GiB is
a conservative admission budget for both images plus headroom, still requiring
complete cold-run validation. Prewarming the pinned Node tool cache avoids its
temporary download/extraction overhead; it is not image-capacity evidence. See
[release capacity checks](../../docs/RELEASE.md) for the measured failure and gates.
PR jobs and native builds stay on the disposable OCI pool. This shares the
edge host kernel and administrator trust; see [ADR-0022](../../docs/adr/ADR-0022-bc-edge-rootless-publisher.md).
Existing company and vendor services must retain their configuration and state.

Provision with `GH_BIN=chef-gh bash deploy/ci-runners/provision-bc-publisher.sh
prepare`, then `register`, then `verify`. The wrapper verifies the fixed host,
the Commander-only organization group and its exact two main workflow refs
before any host change. The bootstrap installs signed, version-pinned Docker
packages with system daemons masked, a checksum-pinned Actions runner, and
a fixed static QEMU 10.0.2 extracted from a pinned Debian package for the AMD64
container probe (Noble QEMU 8.2 crashes with Node). Registration uses an ephemeral
token over encrypted stdin; the publisher account has no privileged groups.
Its runner identity is `bc-edge-1-commander-publisher`. The offline Azure
registration may coexist during preparation and is retired after live proof.

The group admits only `release-artifact.yml@refs/heads/main` and the secretless
`release-publisher-smoke.yml@refs/heads/main`. Do not admit feature refs or PR
workflows. Native artifacts are independently built and compared on OCI;
the publisher downloads and revalidates those exact dispatch-run artifacts.
It does not install Rust/Zig. The publish workflow installs its pinned `gh`
CLI before release operations. Operator access requires organization runner
administration and the existing BC SSH account. The wrapper uses `gh` by
default (`GH_BIN` can select the established operator wrapper).

The previous `bootstrap-platform-publisher.sh` / `provision-platform-publisher.sh`
remain historical Azure recovery tools. `chef-release-sec-01` is deallocated
in disabled subscription `0592e371-dd2b-4b0c-a0b6-4eaa6004267c`; this migration
does not modify that VM or subscription.
