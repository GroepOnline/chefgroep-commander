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
add another coordinator, or borrow a different product's runner group.

| Jobs / workflow                                 | Runner group / label                                                        | Trust and output boundary                                                                                                                   |
| ----------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`, `codeql.yml`, OCI admission smoke     | `commander-ci-ephemeral` / `commander-ci-oci`                               | Disposable verification; PR heads must belong to this repository. No release publication authority.                                         |
| `release-artifact.yml` build, both targets      | `commander-ci-ephemeral` / `commander-ci-oci`                               | PR/main/tag builds; exact-source checksums and repeat-build checks. Build success is not publisher admission or provenance acceptance.      |
| `release.yml` readiness                         | `commander-ci-ephemeral` / `commander-ci-oci`                               | Readiness checks, not a deployment or publication.                                                                                          |
| `graph-refresh.yml`                             | `commander-ci-ephemeral` / `commander-ci-oci`                               | Main/schedule/dispatch automation with repository write permissions; never a PR event. Not release authority.                               |
| `release-artifact.yml` publish, publisher smoke | `commander-release-publisher` / `self-hosted, Linux, X64, artifact-builder` | Separate trusted lane. Publish is an explicit `workflow_dispatch` from `main` with an existing `release_tag`; blank manual dispatch remains build-only. |

No Commander workflow currently selects GitHub-hosted, Blacksmith, or the
retired Azure Spot CI labels. `self-hosted` remains intentional in the trusted
publisher selector; it is not permission to reuse a legacy PR host. Auth and
ChefFactory have their own workflow/group contracts and may not silently fall
back to the Commander pool. Group membership, selected repositories and allowed
workflow refs require fresh authorized GitHub readback, not inference from labels.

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

The trusted `artifact-builder` publisher is a separate release authority and
is not part of the retired Spot CI lane. Keep pull-request jobs off it. The
current release host is Azure `chef-release-sec-01` in
`rg-chefgroep-release-sec` (subscription
`0592e371-dd2b-4b0c-a0b6-4eaa6004267c`). The provisioning wrapper pins those
defaults but keeps `SUBSCRIPTION`, `RG` and `VM` explicit overrides for a
reviewed host migration.

Provisioning remains in:

- `bootstrap-platform-publisher.sh`
- `provision-platform-publisher.sh`

The publisher consumes `bootstrap-runner-toolchain.sh` only for the
sha256-pinned Actions runner archive. Native artifacts are built and
cross-checked on the isolated ephemeral builder pool; the trusted publisher
does not install the Rust/Zig build toolchain. The publish workflow installs
its pinned `gh` CLI as a job dependency before using `gh release`, so host
package drift cannot change release semantics. It is registered at organization scope
(`https://github.com/GroepOnline`) into the selected-repository
`commander-release-publisher` runner group; repo-scoped registration cannot
satisfy the workflow's `runs-on.group` selector. The canonical persistent
runner identity is `chef-release-sec-01`. The wrapper verifies that the group
admits `GroepOnline/chefgroep-commander` and exits without host mutation when
that one runner is already online with both `artifact-builder` and
`release-publisher`. Existing but unhealthy or ambiguous group state fails
closed instead of auto-provisioning a second publisher. If provisioning is
actually needed, existing on-host registration metadata must match runner name,
organization URL and group.

Provisioning uses Azure managed run-command; it does not open an SSH path to the
release host. The operator credential therefore needs the GitHub organization
self-hosted-runner permission required to read the group and mint an
organization runner registration token, in addition to Azure rights for the
release VM. The wrapper uses the standard `gh` CLI by default (`GH_BIN` is
overrideable); it does not depend on a workstation-only account wrapper.
