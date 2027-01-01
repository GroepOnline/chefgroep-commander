# Cutting a Commander release

A canary may start only from an immutable exact-SHA artifact with a semver, checksums, and an explicit rollback target. Canary-to-stable promotion reuses that artifact. Do not rebuild between stages.

This document is the cut procedure. Install and activation live in `docs/MIGRATION.md`. `docs/CANARY.md` is CHE-199's vendor-off procedure, not the install-source SSOT for a cut.

## Version SSOT

`package.json` `version` is the product version. The Cargo workspace inherits the same value. `scripts/check-version-sync.mjs` fails CI when root npm, first-party `packages/*/package.json`, `[workspace.package]`, or workspace package versions in `Cargo.lock` drift. Native CI additionally runs Cargo with `--locked` to detect full dependency-resolution drift.

Bump that one number, then let the check fail until every first-party package matches.

The read-only readiness check accepts an existing same-version tag on an ancestor only when later main changes are confined to the named release workflows (`release.yml`, `release-artifact.yml`, `release-publication-probe.yml`), `.github/scripts/probe-release-publication.mjs`, repository metadata that never ships in the runtime artifact (`.github/ISSUE_TEMPLATE/`, `.github/pull_request_template.md`, `.gitignore`, `README.md`), `STRATEGY.md`, `deploy/ci-runners/README.md`, `docs/`, `tests/`, `wiki/`, the readiness script itself, or `scripts/publish-release-images.sh`. The probe and documentation exceptions cover publication evidence and planning; they do not change the tagged runtime. Publication repairs can therefore reuse immutable source. Changes or deletions of product source, renames out of source, unknown paths, and unrelated tags still require a version bump. The requested publication tag must match protected main version; the publisher verifies main-to-tag path restrictions before checking out the immutable source. The main-owned publication script must remain present. This does not move the tag or authorize a new cut.

## Cut sequence

1. Merge the release-candidate PR to `main`. Note the merge commit SHA. Squash rewrites SHAs, so never tag a PR head.
2. Create an annotated tag on that same commit and push it. The tag name must be `v` plus the manifest version. A tag push does not start another build; the required source/native gates and exact-head artifact install/MCP smoke already ran in `CI`.
3. After the tag exists, dispatch `release-artifact.yml` from `main` with `release_tag=<that v<semver> tag>`. A lightweight preflight verifies main, version, tag ownership and ancestry before either architecture is queued. Both builds receive the resolved immutable source SHA and independently build it twice on OCI. The trusted publisher separately checks out the exact protected-main dispatch SHA and proves the requested tag is its ancestor using inline workflow code; only then may it check out or execute tag-owned repository scripts. It downloads that same dispatch run's artifacts and does not cargo-rebuild. Keeping the trusted job on the `main` workflow ref lets `commander-release-publisher` remain workflow-restricted without per-tag runner-group policy edits.
4. A blank manual dispatch remains a build-only preview. Main pushes run normal CI without an additional four native release builds. Same-ref previews supersede older previews; publication is serialized by release tag and is never canceled by a newer preview. Canary-to-stable promotion reuses the bytes from the explicit release dispatch. Do not rebuild between promotion stages.
5. **Mandatory production rollout and live smoke gate (required to close every release):** Publication alone does not close a release. Using existing operator credentials (never GitHub Actions cloud/SSH secrets), execute the rollout helper against the live `commander.chefgroep.online` origin, confirm `scripts/ci/verify-public-mcp.mjs --internal-read-discovery` passes (including OAuth 2.1 metadata on `/.well-known/mcp/server-card.json` and multi-client CORS), and dispatch `.github/workflows/live-mcp-smoke.yml` to record a green live smoke receipt.

Authoritative native builds force `COMMANDER_RUNTIME_DEPS_CACHE=0`. Each
determinism leg performs its own locked `npm ci`; two copies of one mutable
`node_modules` cache are not independent evidence. The reusable dependency
tree is a trusted build-user optimization for non-authoritative work, not an
integrity-checked source for release provenance.
The release workflow caches verified npm downloads and Cargo dependency data
(registry/git); it never restores compiled targets, Cargo binaries or installed
`node_modules` between the two reproducibility legs.

Gates that fail closed:

- tag is `v<semver>`, not `vfoo`;
- tagged commit is an ancestor of the exact protected-main dispatch SHA before
  any tag-owned repository script executes;
- manifest `version` equals the tag;
- manifest `git_sha` equals the tagged commit;
- sidecar SHA-256 matches the tarball bytes.

## What the Release contains

For each target in `RELEASE_TARGETS` (`x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`; ADR-0019), all published together or not at all:

- native tarball (`schema_version` 2) whose manifest `native_target` matches;
- `.sha256` sidecar;
- inner `SHA256SUMS`, published as `<tarball>.SHA256SUMS`;
- provenance body: source SHA, git tree, native target, rustc, donor pin from `upstream.lock.json`, and `Rollback target: <previous v* tag or none>`;
- a GitHub build-provenance attestation per published tarball, made after the Release exists. Check one with `gh attestation verify <tarball> -R GroepOnline/chefgroep-commander`.

The same trusted main-dispatch publisher additionally ships:

- a checksummed plugin tarball with all ten first-party skills, portable/OpenAI
  manifests and the deployment-configured MCP URL;
- a GHCR multi-platform image (`linux/amd64`, `linux/arm64`) derived from the
  exact verified native tarballs, not from a separate source rebuild;
- `release-image.json` binding the registry digest to the source SHA, plus image
  provenance. Pull by digest for activation, not by a moving `latest` pointer.

Before cutting a complete release, configure repository variable
`COMMANDER_RELEASE_MCP_URL` to the approved authenticated HTTPS `/mcp` endpoint.
Missing configuration stops publication; no example domain is shipped. Optional
`COMMANDER_OPENAI_APP_ID` must name a real registered OpenAI MCP connection.
Registry login uses a private temporary Docker configuration. It remains available
through image attestation and verification. Those steps receive both the private
`DOCKER_CONFIG` and a temporary `HOME` with the matching `.docker/config.json`.
Only image attestation and verification receive the
temporary HOME; an `always()` step removes it afterward, including failure
paths. The publisher verifies all tarball and image attestations against the exact
protected-main dispatch commit and saves those results plus the registry index as
a separate Actions artifact. Release manifests continue to bind the immutable tag
commit, which may be an ancestor of that dispatch commit. Builds and PR jobs
receive no registry credentials.

The trusted publisher needs GHCR package-write authority and the Docker
CLI/daemon; PR verification/build jobs receive neither registry credentials nor
package-write permissions. Its runner group remains pinned to the `main` workflow
ref; release tags are explicit dispatch inputs, not runner-group policy entries.
No new runner pool is introduced.

The image publication shell script comes from the exact reviewed main dispatch
commit, allowing publication repairs without moving the source tag. Its verified
runtime tarballs, Dockerfile and gateway smoke still come from the immutable tag.
The binary identity probe uses the native CLI's usage contract (exit 2 plus its
usage diagnostic); the subsequent MCP smoke must independently pass.

The container base is a pinned official Node 22.22.1 Bookworm multi-platform index;
the Dockerfile has no RUN, dependency install or native compilation. The image runs
as unprivileged `node`, defaults to the existing loopback bind and uses the existing
gateway. Configure device identity, authenticated remote bind, workspace mounts and
state roots explicitly at deployment; host-specific paths and secrets are not baked in.
The full Bookworm base includes Git for workspace inspection without an extra
dependency-install layer. The BC edge rootless publisher probes the binary identity
and gateway/native MCP behavior in both images before the first registry push.
ARM64 runs natively; AMD64 runs through distro QEMU. The image receipt records
host architecture and which probe was emulated. Native AMD64 execution remains
the OCI build lane's evidence. See [ADR-0022](adr/ADR-0022-bc-edge-rootless-publisher.md)
and [publisher provisioning](../deploy/ci-runners/README.md#trusted-publisher).

The secretless publisher smoke requires 4 GiB of free space as a baseline; passing
it does not establish capacity for a cold dual-image publication. The release
workflow additionally requires at least 8 GiB on the actual Docker-root and
runner-temp filesystems before registry authentication. In the
[v0.3.8 publication attempt](https://github.com/GroepOnline/chefgroep-commander/actions/runs/42458226707),
the first cold full-Bookworm architecture consumed about 3 GiB. The 8 GiB admission
budget reserves room for both architectures and headroom, but remains a conservative
budget to validate in a complete cold run, not a proven upper bound.

The image publisher rechecks the Docker-root, artifact and build-context filesystems
before each architecture build (at least 4 GiB remaining) and before the first
registry write (at least 1 GiB remaining). Failed or malformed disk observations
stop publication. Both image probes must still pass before any registry write.
Node-cache prewarming avoids repeating `setup-node`'s temporary download/extraction
overhead and persistent tool-cache growth; it does not substitute for these image
capacity checks. Normal publication performs no image/container/volume cleanup.

Publication refuses to replace existing semver image tags, including architecture
tags from a partial cut. A partial registry publication requires an explicit reviewed
recovery decision; do not delete, retag or rebuild an existing publication silently.

Source-profile tarballs (`schema_version` 1) stay a development/compatibility bundle. They also carry `version`. They are not the production cutover artifact.

Host rollback (`deploy/linux/rollback.sh --to=previous|vendor|<git-sha>`) is a different layer from the GitHub `Rollback target:` tag. The Release pointer names the previous published artifact. The host script moves `current` on a device.

## After publish

### Mandatory production rollout and live smoke gate

A release is **not complete** until the published `v<semver>` artifact/digest is active on the live `commander.chefgroep.online` origin and passes live smoke verification. All production mutations stay under explicit operator execution—do not add GCP or SSH credentials to GitHub Actions workflows.

Use the repo-owned rollout helper `scripts/rollout-release.mjs`, which enforces pre-rollout validation and runs `scripts/ci/verify-public-mcp.mjs --internal-read-discovery` as a mandatory final step whenever `--apply` is used:

- **Cloud Run origin** (downloads `release-image.json` from the published GitHub Release, pins the `@sha256:...` digest, validates the four `COMMANDER_OAUTH_*` JWKS variables, runs `gcloud run services replace --dry-run`, applies, and runs the live smoke gate):

  ```bash
  # Dry-run first (no mutation)
  node scripts/rollout-release.mjs \
    --target cloud-run \
    --release-image /path/to/release-image.json \
    --service-account <SERVICE_ACCOUNT> \
    --project <PROJECT_ID> \
    --region <REGION>

  # Apply rollout and run mandatory live smoke gate
  node scripts/rollout-release.mjs \
    --target cloud-run \
    --release-image /path/to/release-image.json \
    --service-account <SERVICE_ACCOUNT> \
    --project <PROJECT_ID> \
    --region <REGION> \
    --apply
  ```

- **Linux origin host** (validates `deploy/linux/ensure-runtime-env.mjs` passes with `oauth_jwks_configured=true` before invoking opt-in `deploy/linux/update.sh --apply --confirm`, then runs the live smoke gate):

  ```bash
  # Check env and available release first (read-only)
  node scripts/rollout-release.mjs \
    --target linux \
    --env-file "${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander/env"

  # Apply rollout (requires explicit --confirm) and run mandatory live smoke gate
  node scripts/rollout-release.mjs \
    --target linux \
    --env-file "${XDG_CONFIG_HOME:-$HOME/.config}/chefgroep-commander/env" \
    --apply --confirm
  ```

- **Record the live smoke receipt before closing the release:**

  ```bash
  gh workflow run live-mcp-smoke.yml --repo GroepOnline/chefgroep-commander --ref main
  ```

  Confirm the dispatched `.github/workflows/live-mcp-smoke.yml` run passes (verifying HTTP 200 on `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-protected-resource`, and `/.well-known/mcp/server-card.json` with OAuth 2.1 metadata, anonymous 401 Bearer challenge, and HTTP 204 CORS preflight with `Vary: Origin` for all four trusted origins).

### Rollback commands

If the post-rollout smoke gate fails or production regresses:

- **Linux host rollback:**
  ```bash
  deploy/linux/rollback.sh --to=previous
  node scripts/ci/verify-public-mcp.mjs --internal-read-discovery
  ```
- **Cloud Run rollback:**
  ```bash
  gcloud run services update-traffic chefgroep-commander-gateway \
    --to-revisions=<PREVIOUS_READY_REVISION>=100 \
    --project=<PROJECT_ID> \
    --region=<REGION> \
    --quiet
  node scripts/ci/verify-public-mcp.mjs --internal-read-discovery
  ```
  Alternatively, re-run `scripts/rollout-release.mjs --target cloud-run --apply` with the previous release's `release-image.json`.

### Vendor-off canary

CHE-199 owns the vendor-off canary. Install the published tarball for the host architecture with `install-artifact.sh --require-native`; on ARM64 hosts this is the first native proof of the cross-built artifact. Do not retire vendor Desktop Commander until that canary and the rollback drill are green.

## Complete Release Hierarchy

The table below documents the full release sequence from repository genesis (`v0.0.1`) through the latest publication line:

| Release    | Tag         | Commit / Base | Rollback Target          | Key Architectural Milestones                                                                                                                                                                                                                                               |
| ---------- | ----------- | ------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **v0.0.1** | `v0.0.1`    | `b4cf9be`     | _none_                   | **Genesis Anchor:** Core architecture specification, Desktop Commander donor M0 baseline pin (`upstream.lock.json`, CHE-161, #1).                                                                                                                                          |
| **v0.1.0** | `v0.1.0`    | `f2f5da0`     | `none` (vendor fallback) | **First Cuttable Release:** Native `commanderd` schema-v2 tarball (CHE-215), cutover health diagnostics (CHE-214), foundation `machine.run`/`machine.task`, Tailscale routing.                                                                                             |
| **v0.2.0** | `v0.2.0`    | `997a4c5`     | `v0.1.0`                 | **Target Fabric:** Standalone target fabric (ADR-0009), Daytona provider integration (ADR-0012), core/provider/extension boundary (ADR-0010), request-scoped budgets (#58).                                                                                                |
| **v0.2.1** | `v0.2.1`    | `4322434`     | `v0.2.0`                 | **Process Lifecycle:** Native noninteractive task stdin closure on spawn and child cancellation failure recovery.                                                                                                                                                          |
| **v0.2.2** | `v0.2.2`    | `47c6e00`     | `v0.2.1`                 | **Artifact Reproducibility:** Locked production JS dependencies bundled in release artifacts; real installed-agent canary proof.                                                                                                                                           |
| **v0.2.3** | `v0.2.3`    | `2a1f058`     | `v0.2.2`                 | **Hardened Security & Storage:** Screenshot hop authentication (CHE-222, #90), native content-addressed snapshots (CHE-165, #94), verified installer digest records (CHE-200, #100), unique-diff census (#95).                                                             |
| **v0.2.4** | `v0.2.4`    | `ac2d624`     | `v0.2.3`                 | **Privacy-Safe Telemetry:** Sentry and PostHog adapters with fail-closed privacy bounds (CHE-248, #105, ADR-0018), retirement workloads (#103), Herdr ancestor proofs (#102).                                                                                              |
| **v0.3.0** | _candidate_ | `main`        | `v0.2.4`                 | **M5 Substrate Convergence:** Workload identity & quota envelopes (CHE-191, #93), placement resolver with exclusive leases (CHE-192, #92), ChefShare evidence refs and Brain-safe statements (CHE-193, #91), authenticated alpha ops evidence (#104), code quality (#106). |

## v0.3.0 consolidation

The source candidate includes the recovered gateway MCP negotiation, patched
root and Cloudflare dependency trees, both-install audit coverage, and preserved
remote-only work. See [the October 11 consolidation record](audit/2026-10-11-release-consolidation.md).
The Azure publisher's disabled subscription prompted an authorized migration
to the BC edge rootless account. Source/CI acceptance and host preparation
do not imply a published v0.3.0 artifact or product deployment. The immutable
v0.3.0 tag predates the combined MCP hardening and is not moved; the complete
release candidate is therefore v0.3.1. Publication
requires the restricted main-workflow admission and verified tagged dispatch.
