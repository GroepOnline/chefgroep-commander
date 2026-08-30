---
title: "feat: release integrity — semver SSOT and tag-driven immutable release publication"
date: 2026-08-30
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
execution: code
product_contract_source: ce-plan-bootstrap
origin: "CHE-196 gate 2 (release integrity), Commander M4 runbook 'Release gate'"
depth: standard
---

# feat: Release integrity — semver SSOT and tag-driven immutable release publication

**Target repo:** GroepOnline/chefgroep-commander
**Branch:** `joep12/commander-release-integrity`, stacked on PR #25 (`joep12/che-215-native-artifacts`). Merge order: #25, then this. PR #24 is already on `main`.

Preservation note: this resume keeps R1–R5 and U1–U4 IDs. It adds Goal Capsule / Product Contract / Planning Contract headings, corrects KTD4 to the peeled commit, and adds R6 / KTD6 / U5 for Minimize Reader Load on the publish identity path.

## Goal Capsule

- **Objective:** Land CHE-196 gate-2 *machinery* on this PR: semver SSOT, immutable exact-SHA native artifacts, checksum/provenance, tag-driven GitHub Release publication, plus one named peeled-commit identity. CHE-196 hard-exit gate 2 stays open until a post-merge `v0.1.0` Release exists. A reader of the workflow can answer "which commit was built and published?" from one named identity.
- **Authority:** M4 runbook Release gate; CHE-196; this file. `session-settled:` KTDs outrank unlabeled ones.
- **Stop:** Do not cut `v0.1.0` until #25 and this PR are both on `main`. Do not retire vendor. Do not cargo-rebuild between canary and stable. Do not introduce a third SHA name for the same commit.
- **Tail:** Overlay `work_engine_mode: off` — the current Cursor session authors units. Ship with `kater_pr_gate`, not `ce-babysit-pr` watchers.

---

## Product Contract

### Summary

ChefGroep Commander has a deterministic native artifact pipeline but CHE-196 gate 2 still needs a version SSOT, semver on the manifest, and a tag-driven GitHub Release with a rollback pointer. This plan is that publication-machinery slice, plus a reader-load constraint on how the workflow names the commit it builds. Merging this PR does not close the hard exit.

Out of scope here: CHE-197 native durability remainder, CHE-199 vendor-off canary, CHE-200 fleet, PR #16 Daytona (M5).

### Problem Frame

The M4 runbook's release gate says: a canary may not start until the candidate is an immutable exact-SHA artifact with semver, checksum/provenance, version metadata, and an explicit previous known-good rollback artifact. Canary-to-stable promotion reuses that artifact.

The branch already implements R1–R5. The remaining work on this branch is identity load: the workflow asks a reader to hold `SOURCE_REF`, `SOURCE_SHA`, `GITHUB_SHA`, and `COMMIT`, and it splits "is this tag even a semver?" from "what commit does it name?" across two steps. `SOURCE_REF` is the unpeeled PR-head-or-event selector (`github.event.pull_request.head.sha || github.sha`), not a second name for the peeled commit. CHE-196 gate 2 itself still needs the post-merge Release cut.

### Requirements

- R1. One semver source of truth: root `package.json` `version` governs; Rust crates inherit one workspace version; a CI-enforced sync check fails the build on drift. Initial version: `0.1.0`.
- R2. The release artifact manifest (`release-manifest.json`) carries the product `version` (semver) alongside the existing `git_sha`/`git_tree`/`commanderd_sha256`, for both source and native profiles, without breaking existing installer/doctor consumers.
- R3. Pushing a tag `v<semver>` publishes a GitHub Release for that exact SHA: deterministic double build, installer dry-run, then a Release carrying the tarball, its `.sha256`, the extracted `SHA256SUMS`, and provenance notes. The job fails closed when the tag's semver does not equal the manifest/package version or the tagged commit is not an ancestor of `main`.
- R4. Each Release names its rollback target: the previous published release tag (or `none` for the first). Machine-recoverable via `gh release list`.
- R5. A release runbook (`docs/RELEASE.md`) documents cut → verify → publish → CHE-199 handoff → rollback. `docs/RELEASE.md` is the cut-and-obtain-bytes path (published tarball plus `docs/MIGRATION.md` `install-artifact`). `docs/CANARY.md` stays CHE-199's vendor-off procedure and is not the install-source SSOT for this slice. `CHANGELOG.md` starts at `0.1.0`.
- R6. The publish path has one named commit identity after checkout. A new reader can answer "where does the built SHA come from?" and "what can change it?" without tracing a job-env ref, a GITHUB_ENV peel, and a second `COMMIT` local. Fail-closed gates stay fail-closed. (session-settled KTD6)

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Root `package.json` is the version SSOT.** Rust crates adopt `[workspace.package] version` + `version.workspace = true`; a Node check script asserts root npm version == Cargo workspace version. Chosen over a standalone `VERSION` file: both ecosystems already require their manifests, so a third file only adds drift surface.
- KTD2. **Manifest gains an additive `version` field; `schema_version` stays `2`.** Consumers read named fields, so an additive key is non-breaking. Chosen over bumping to schema 3: a bump would force installer changes in the same PR and couple this slice to CHE-215 internals.
- KTD3. **Release publication is a separate job in `release-artifact.yml`, gated `if: startsWith(github.ref, 'refs/tags/v')`, with `permissions: contents: write` on that job only.** Workflow-level permissions stay `contents: read`. The publish job downloads the same-run `build` artifact. A tag push starts a new workflow run that builds the peeled commit; publish does not cargo-rebuild. Chosen over a new workflow file: one pipeline, one pairing of upload/download names.
- KTD4. **Peeled-commit gates, not tag-object SHAs and not branch names.** Annotated tags make the event SHA a tag object. Manifest `git_sha`, installer `--expected-sha`, and `git merge-base --is-ancestor` use the peeled commit. Artifact *names* may keep the raw event SHA so upload and download stay paired. Squash/rebase rewrites SHAs, so tags are cut on the post-merge main commit.
- KTD5. **Stacked delivery.** This branch bases on PR #25's head because #25 rewrites the artifact pipeline to native schema-v2. If #25 merges first, rebase onto `main` before merging this PR.
- KTD6. **One domain name for the peeled commit: `SOURCE_SHA`.** (session-settled: user-directed — chosen over adding more helper scripts or keeping `SOURCE_REF` / `SOURCE_SHA` / `COMMIT` as three live names: Minimize Reader Load, attached to this LFG invoke; extra wrappers increase layers without hiding a decision.) Collapse tag-shape reject and peel into one "Resolve commit identity" step before `setup-node`. Keep `write-release-notes.mjs` and `check-release-publish-gates.mjs` as two scripts: verify versus render are different jobs. Do not add a third shell wrapper.

### High-Level Technical Design

Directional only — not an implementation spec.

```mermaid
sequenceDiagram
  participant Event as Tag or PR event
  participant Identity as Resolve commit identity
  participant Build as Native double-build
  participant Publish as Publish job
  Event->>Identity: tag name plus event SHA
  Identity->>Identity: reject non-semver tags
  Identity->>Identity: peel to SOURCE_SHA
  Identity->>Build: SOURCE_SHA
  Build->>Publish: same-run tarball named by event SHA
  Publish->>Publish: peel event SHA to SOURCE_SHA
  Publish->>Publish: gates then notes then gh release
```

The invariant at the boundary: after identity resolution, every consumer of "what commit is this artifact?" reads `SOURCE_SHA`. The event SHA is only the Actions artifact key.

### Assumptions

- `0.1.0` as the first published version (pre-1.0). Inferred — flag in PR body.
- Self-hosted `heavy` runners have `gh`. Verified at implementation time.
- Publishing with default `GITHUB_TOKEN` (`contents: write` on the publish job) is acceptable.
- Combining semver-reject with peel does not make `vfoo` more expensive: checkout still happens; cargo still does not.

---

## Implementation Units

### U1. Semver SSOT and version sync check

- **Goal:** Root `package.json` at `0.1.0` governs; Cargo workspace inherits one version; drift fails CI.
- **Requirements:** R1
- **Dependencies:** none
- **Files:** `package.json`, `packages/*/package.json`, `Cargo.toml`, `crates/protocol/Cargo.toml`, `crates/commanderd/Cargo.toml`, `scripts/check-version-sync.mjs`, `tests/release/version-sync.test.mjs`, `.github/workflows/ci.yml`
- **Approach:** Set root and first-party packages to `0.1.0`. Workspace Cargo version inherits. `scripts/check-version-sync.mjs` compares root npm to `[workspace.package]` and to `packages/*/package.json`. Wire into `test` glob, `ci.yml` baseline, and `lint` `node --check`.
- **Patterns to follow:** `scripts/check-provenance.mjs`, `tests/provenance/*.test.mjs`.
- **Test scenarios:** matching versions exit 0; mismatch names both values; missing workspace version fails closed.
- **Verification:** `tests/release/version-sync.test.mjs`. No local cargo.

### U2. Version in release manifest

- **Goal:** `release-manifest.json` carries the product semver for both source and native profiles.
- **Requirements:** R2
- **Dependencies:** U1
- **Files:** `scripts/build-release-artifact.sh`, `scripts/build-runtime-from-source.sh`, `tests/release/manifest-version.test.mjs`, `tests/deploy/native-artifact.test.mjs`
- **Approach:** Read version from the archived `package.json` at `$SHA`. Native keeps `schema_version: 2`. Source keeps `schema_version: 1`. Abort if version is missing or empty.
- **Test scenarios:** source-profile HEAD artifact matches root version; two source builds of the same SHA produce identical `.sha256`; missing version aborts.
- **Verification:** source-profile tests on laptop; native on CI heavy runner.

### U3. Tag-driven GitHub Release publication

- **Goal:** Pushing `v<semver>` publishes an immutable GitHub Release with artifact, checksums, provenance, and rollback pointer.
- **Requirements:** R3, R4
- **Dependencies:** U1, U2
- **Files:** `.github/workflows/release-artifact.yml`, `scripts/check-release-publish-gates.mjs`, `scripts/write-release-notes.mjs`, `tests/release/publish-gates.test.mjs`
- **Approach:** `tags: ['v*']`. Publish job `needs: build`, tag-gated, job-level `contents: write`. Gates extracted to `check-release-publish-gates.mjs`. Notes via `write-release-notes.mjs` so YAML indent cannot leak into the body. Fetch `origin/main` with the job token only when that ref is missing.
- **Execution note:** Workflow behavior is proven by lock tests plus the post-merge `v0.1.0` tag; do not run the native double-build on the laptop.
- **Test scenarios:** `vfoo` fails the gate script; tag/manifest mismatch fails; non-ancestor fails; sidecar mismatch fails; rollback printer skips current tag and drafts; annotated tag object peels to a different commit; notes start at column 0.
- **Verification:** `tests/release/publish-gates.test.mjs` and the workflow-lock test in `tests/deploy/native-artifact.test.mjs`.

### U4. Release runbook and changelog

- **Goal:** A maintainer can cut, verify, publish, and roll back from the docs.
- **Requirements:** R5, R4
- **Dependencies:** U3, U5
- **Files:** `docs/RELEASE.md`, `CHANGELOG.md`, `README.md`
- **Approach:** Document annotated tag on the post-merge main commit, one "Resolve commit identity" step (reject non-semver tags then peel) before native build, `SOURCE_SHA` as the peeled-commit name in both jobs, same-run publish download, and the two rollback layers (Release body vs host `rollback.sh`). Do not copy `docs/CANARY.md`'s checkout install into `RELEASE.md`.
- **Test scenarios:** Test expectation: none — documentation. Reviewed against the implemented workflow.
- **Verification:** Docs match workflow behavior; links resolve.

### U5. One commit identity in the artifact workflow

- **Goal:** Collapse tag-shape reject and peel into one identity step; use `SOURCE_SHA` in both jobs; lock the `origin/main` skip. A reader finds the built commit in one step.
- **Requirements:** R6
- **Dependencies:** U3
- **Files:** `.github/workflows/release-artifact.yml`, `tests/deploy/native-artifact.test.mjs`
- **Approach:** Per KTD6, one build-job step named for commit identity runs after checkout and before `setup-node`. Inline the live selector `${{ github.event.pull_request.head.sha || github.sha }}` (do not keep a job-env domain name `SOURCE_REF`). On tag refs, reject non-`v<semver>` then peel that selector to `SOURCE_SHA`; on other events, peel only. Do not peel `GITHUB_SHA` in the build job. Write `SOURCE_SHA` to `GITHUB_ENV`. Delete the separate reject step and the later peel step. In publish, peel `GITHUB_SHA` into `SOURCE_SHA` (not `COMMIT`) and pass `--commit="$SOURCE_SHA"`. Keep the upload-artifact name on the same PR-head-or-event expression. Do not add scripts. Do not merge notes into the gate script. Lock `if ! git rev-parse --verify origin/main` next to the extraheader assertion. Replace the `SOURCE_REF` lock with a lock on that selector plus `rev-parse ^{commit}`. U4 documents `SOURCE_SHA` after this unit lands.
- **Patterns to follow:** existing workflow-lock test in `tests/deploy/native-artifact.test.mjs`; fail-closed tag regex already in the reject step.
- **Test scenarios:**
  - Happy: workflow contains one identity step name; `SOURCE_SHA` is what the native builder, `--expected-sha`, and publish `--commit` consume; `COMMIT=` is absent.
  - Edge: `v*` still triggers the workflow; identity step still precedes `setup-node` and `build-native-release-artifact.sh`.
  - Error: non-semver tag still exits in that identity step (regex stays in the yaml lock).
  - Integration: lock test requires the origin/main existence skip and the bearer extraheader together.
- **Verification:** `node --test tests/deploy/native-artifact.test.mjs tests/release/*.test.mjs` from the worktree. No cargo.

---

## Scope Boundaries

**In scope:** version SSOT, manifest version field, tag-driven Release publication, runbook/changelog, one named peeled-commit identity in the workflow.

### Deferred to Follow-Up Work

- Cutting the actual `v0.1.0` tag and first Release — after this stack merges to `main`.
- Doctor/`/healthz` surfacing the semver (CHE-214 follow-up).
- Fleet drift reporting against published releases (CHE-200).
- Refreshing `origin/main` on reused self-hosted workspaces (existence skip stays; stale-behind fails closed).

**Outside this plan:** CHE-197 durability remainder, CHE-199 canary execution and rollback drill, CHE-200 fleet rings, vendor retirement, PR #16 Daytona (M5).

## Risks & Dependencies

- **Stacked base churn:** rebase onto live #25, then onto `main` once #25 merges.
- **Workflow-file merge scope:** squash with the `chefadmin-netizen` subshell token.
- **Runner availability:** spending-limit or offline-runner is infra — do not weaken gates.
- **Tag-before-merge hazard:** tagging a PR head fails the ancestor gate by design.

## Verification Contract

| Gate | Applies to | Done signal |
| --- | --- | --- |
| `node --test tests/release/*.test.mjs tests/deploy/native-artifact.test.mjs` | U1–U3, U5 | 0 fail |
| `npm run lint` | new scripts | exit 0 |
| PR required checks on exact head | U3, U5 | `merge-gate` SUCCESS after notify; no poll loop |
| Post-merge `v0.1.0` | R3–R5 | Release tarball digest matches that tag run's build job |

No cargo/rustc on laptop `joep`.

## Definition of Done

- R1–R6 implemented and verified per unit verification.
- Stack merged in order (#25 → this PR) under exact-head green + independent review + P1 latch.
- This PR is done when R1–R6 are merge-ready. The Verification Contract `v0.1.0` row remains the remaining publication gate; it does not close CHE-196 by merging this PR.
- A reader of `release-artifact.yml` can name the built commit from one step without holding a second local `COMMIT`.
