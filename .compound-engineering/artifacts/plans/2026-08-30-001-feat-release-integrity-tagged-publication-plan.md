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
**Branch:** `joep12/commander-release-integrity`, stacked on PR #25 (`joep12/che-215-native-artifacts`) → PR #24 (`joep12/che-214-runtime-health`) → `main`. Merge order: #24, #25, then this.

## Summary

ChefGroep Commander has a deterministic, content-addressed artifact pipeline (schema-v2 native tarballs, double-build determinism check, installer dry-run) but no release: every version is `0.0.0`/`0.1.0`, the artifact manifest carries no semver, no git tag exists, and `release-artifact.yml` only uploads 90-day Actions artifacts. CHE-196 hard exit gate 2 ("Release integrity") requires a semver release, an immutable exact-SHA artifact, checksum/provenance, and deployed-version evidence. This plan delivers that slice: a version single-source-of-truth, semver in the artifact manifest, a tag-driven GitHub Release publication job with a rollback pointer, and the release runbook.

Out of scope here (other M4 lanes): CHE-197 native durability remainder, CHE-199 vendor-off canary execution, CHE-200 fleet rollout, PR #16 Daytona (M5).

---

## Problem Frame

The M4 runbook's release gate says: "A canary may not start until the candidate is an immutable exact-SHA artifact with semver, checksum/provenance, version metadata and an explicit previous known-good rollback artifact. Canary-to-stable promotion must reuse the same artifact; no rebuild between stages."

Current state (evidence):

- `package.json` and all `packages/*/package.json` are `"version": "0.0.0"`; crates are `0.1.0` with no workspace `version` inheritance (root `Cargo.toml` already has `[workspace.package]` for edition/license/rust-version only; crates set `version = "0.1.0"` locally).
- Native `scripts/build-release-artifact.sh` writes schema-v2 `release-manifest.json` with `git_sha`, `git_tree`, `commanderd_sha256`, toolchain versions — but no product `version` field. Source profile `exec`s `scripts/build-runtime-from-source.sh`, which writes a schema-v1 heredoc manifest (also no `version`). CI (`.github/workflows/release-artifact.yml`) builds via `scripts/build-native-release-artifact.sh`, which wraps the native path of `build-release-artifact.sh`.
- `.github/workflows/release-artifact.yml` triggers on push/PR/dispatch only (no tags), `contents: read`, uploads Actions artifacts with 90-day retention. `gh release list` is empty; `git tag -l` is empty.
- No `CHANGELOG.md`, no release runbook; `docs/MIGRATION.md` and `docs/CANARY.md` describe install/activation but not how a release is cut or what "previous known-good" formally is.

## Requirements

- **R1** — One semver source of truth: root `package.json` `version` governs; Rust crates inherit one workspace version; a CI-enforced sync check fails the build on drift. Initial version: `0.1.0`.
- **R2** — The release artifact manifest (`release-manifest.json`) carries the product `version` (semver) alongside the existing `git_sha`/`git_tree`/`commanderd_sha256`, for both source and native profiles, without breaking existing installer/doctor consumers.
- **R3** — Pushing a tag `v<semver>` publishes a GitHub Release for that exact SHA: deterministic double build (existing property preserved), installer dry-run, then a Release carrying the tarball, its `.sha256`, the extracted `SHA256SUMS`, and provenance notes (source SHA, tree, native target, toolchain, donor pin from `upstream.lock.json`). The job fails closed when the tag's semver does not equal the manifest/package version or the tagged commit is not an ancestor of `main`.
- **R4** — Each Release names its rollback target: the previous published release tag (or `none` for the first). This is release-level metadata in the Release body, machine-recoverable (`gh release list`).
- **R5** — A release runbook (`docs/RELEASE.md`) documents cut → verify → publish → canary handoff (CHE-199) → rollback, consistent with `docs/MIGRATION.md`/`docs/CANARY.md`; `CHANGELOG.md` starts at `0.1.0`.

## Key Technical Decisions

- **KTD1 — Root `package.json` is the version SSOT.** Rust crates adopt `[workspace.package] version` + `version.workspace = true`; a Node check script asserts root npm version == Cargo workspace version. Chosen over a standalone `VERSION` file: both ecosystems already require their manifests, so a third file only adds drift surface.
- **KTD2 — Manifest gains an additive `version` field; `schema_version` stays `2`.** Consumers (`install-artifact.sh`, doctor) read named fields, so an additive key is non-breaking. Chosen over bumping to schema 3: a bump would force installer changes in the same PR and couple this slice to CHE-215 internals.
- **KTD3 — Release publication is a separate job in `release-artifact.yml`, gated `if: startsWith(github.ref, 'refs/tags/v')`, with `permissions: contents: write` on that job only.** Workflow-level permissions stay `contents: read`. Chosen over a new workflow file: reuses the existing build job via `needs:` + artifact download, keeping "no rebuild between stages" literal — the published tarball is byte-identical to the gated build output.
- **KTD4 — Tag SHA gates, not branch names.** The release job verifies `git merge-base --is-ancestor "$GITHUB_SHA" origin/main` and that the tag name equals `v$(manifest version)`. Rationale: squash/rebase merges rewrite SHAs (known repo learning), so tags are cut on the post-merge main commit; branch-name checks would pass on stale heads.
- **KTD5 — Stacked delivery.** This branch bases on PR #25's head because #25 rewrites the artifact pipeline to native schema-v2; editing `release-artifact.yml` from `main` would conflict. If #24/#25 merge before this PR opens, rebase onto `main` first.

## Assumptions

- `0.1.0` as the first published version (pre-1.0; the M4 canary/rollback drill happens against 0.x releases). Inferred — flag in PR body.
- Self-hosted `heavy` runners have `gh` available or the job uses `GH_TOKEN` with the `softprops`-free path (`gh release create` via preinstalled CLI; fall back to REST via `curl` if absent). Verified at implementation time.
- Publishing releases from the company-owned repo with the default `GITHUB_TOKEN` (`contents: write`) is acceptable; no cross-repo publishing.

---

## Implementation Units

### U1. Semver SSOT and version sync check

**Goal:** Root `package.json` at `0.1.0` governs; Cargo workspace inherits one version; drift fails CI.
**Requirements:** R1
**Dependencies:** none
**Files:** `package.json`, `packages/*/package.json`, `Cargo.toml`, `crates/protocol/Cargo.toml`, `crates/commanderd/Cargo.toml`, `scripts/check-version-sync.mjs` (new), `tests/release/version-sync.test.mjs` (new), `.github/workflows/ci.yml`
**Approach:**
1. Set root `package.json` and all first-party `packages/*/package.json` to `0.1.0`. In root `Cargo.toml`, add `version = "0.1.0"` to the existing `[workspace.package]` table (do not add a second table); crates switch to `version.workspace = true`.
2. `scripts/check-version-sync.mjs` parses root `package.json` and the `[workspace.package]` table in `Cargo.toml` (regex on that block only — not `[workspace.dependencies]` — no toml dependency) and exits non-zero on mismatch, printing both values.
3. Wire the check the same way as provenance: add `tests/release/*.test.mjs` to the root `package.json` `test` script glob list; add a `node --test tests/release/*.test.mjs` step inside the existing `baseline` job in `ci.yml` (no new job); `node --check` the new script from `lint`.
**Patterns to follow:** existing `scripts/check-provenance.mjs` (plain-Node validation script style), `tests/provenance/*.test.mjs` (node:test layout), `ci.yml` per-suite `node --test` steps (CI does not run `npm test` as a single command).
**Test scenarios:**
- Happy: matching versions exit 0 silently.
- Mismatch: differing npm vs Cargo versions exit non-zero and name both values.
- Malformed: missing `[workspace.package]` version exits non-zero (fail closed, not "in sync").
**Verification:** `npm test` passes locally; `cargo metadata` not required (regex parse). No local cargo builds — Rust version inheritance is proven by CI's existing `cargo test --workspace --locked` on the heavy runner.

### U2. Version in release manifest

**Goal:** `release-manifest.json` carries the product semver for both source and native profiles.
**Requirements:** R2
**Dependencies:** U1
**Files:** `scripts/build-release-artifact.sh`, `scripts/build-runtime-from-source.sh`, `tests/release/manifest-version.test.mjs` (new)
**Approach:** Read the version from the archived `package.json` inside the staged tree (the tree at `$SHA`, not the working tree — the artifact must describe its own source). Native profile: pass it into the existing `node -` manifest writer in `build-release-artifact.sh` as an extra argv, emit `version` next to `product`, keep `schema_version: 2` (KTD2 — do not bump to 3). Source profile: the native writer is not used (`build-release-artifact.sh` `exec`s `build-runtime-from-source.sh`); add the same `version` field to that schema-v1 heredoc and keep `schema_version: 1`. Abort if version is missing or empty. Determinism is unaffected (version is a function of the tree). The native CI wrapper `scripts/build-native-release-artifact.sh` needs no change if the native writer is updated.
**Patterns to follow:** native argv writer in `build-release-artifact.sh`; source heredoc in `build-runtime-from-source.sh`. Existing `tests/deploy/native-artifact.test.mjs` / `tests/deploy/artifact-migration.test.mjs` already build both profiles — they should keep passing with an additive field; new assertions live in `tests/release/manifest-version.test.mjs`.
**Test scenarios:**
- Happy: source-profile artifact built from HEAD contains `version` equal to root `package.json` (source profile needs no cargo — runs on laptop).
- Determinism: two source-profile builds of the same SHA produce identical `.sha256` files (extends the existing double-build property to the new field).
- Fail closed: missing/empty version in the staged `package.json` aborts the build with a clear error.
**Verification:** `npm test`; plus one local source-profile build asserting the manifest field. Native profile verified by CI on the PR (heavy runner).

### U3. Tag-driven GitHub Release publication

**Goal:** Pushing `v<semver>` publishes an immutable GitHub Release with artifact, checksums, provenance, and rollback pointer.
**Requirements:** R3, R4
**Dependencies:** U1, U2
**Files:** `.github/workflows/release-artifact.yml`
**Approach:**
1. Add `tags: ['v*']` to the push trigger.
2. New `publish` job: `needs: build`, `if: startsWith(github.ref, 'refs/tags/v')`, `runs-on: [self-hosted, Linux, X64, heavy]`, `permissions: contents: write` (job-level only; workflow stays `contents: read`).
3. Gates before publishing (all fail closed): fetch `origin/main` (tag checkouts with `fetch-depth: 0` do not guarantee that ref); tagged commit is an ancestor of `origin/main` (`git merge-base --is-ancestor` is true when the SHA equals `main` tip); tag name `v$X` equals the `version` in the built manifest; artifact `.sha256` re-verifies.
4. Publish with `gh release create "$TAG"` attaching three assets (tarball, `.sha256`, `SHA256SUMS` extracted from the tarball); body contains source SHA, git tree, native target, toolchain versions, donor pin (`upstream.lock.json` `primary_donor.name` / `commit`), and `Rollback target: <previous v* tag or none>` derived from `gh release list`.
5. No rebuild: the publish job downloads the `build` job's artifact (same run, same bytes).
**Execution note:** This is CI/workflow work — verification is the PR's own CI run plus one real `v0.1.0` tag after merge; do not attempt to execute the workflow locally.
**Test scenarios:**
- Test expectation: none for unit tests — workflow YAML; behavior proven by: (a) PR CI still green on the unchanged build job, (b) post-merge `v0.1.0` tag run publishes a Release with the three assets plus provenance/rollback body, (c) a deliberately wrong tag (e.g. `v9.9.9` on a scratch fork/branch) is NOT exercised on the canonical repo — the gate logic is instead covered by a small extracted script if review demands it.
**Verification:** After the stack merges: cut `v0.1.0` on the main merge commit, confirm the Release exists with tarball, `.sha256`, `SHA256SUMS`, provenance body, and `Rollback target: none`.

### U4. Release runbook and changelog

**Goal:** A maintainer (or agent) can cut, verify, publish, and roll back a release from the docs alone.
**Requirements:** R5, R4
**Dependencies:** U3 (documents its behavior)
**Files:** `docs/RELEASE.md` (new), `CHANGELOG.md` (new), `README.md` (Repository status pointer)
**Approach:** RELEASE.md covers: version bump procedure (U1 SSOT), tag rules (annotated tag on the post-merge main commit — SHA-exact rationale from KTD4), what the publish job does and its gates, promotion contract (canary-to-stable reuses the same artifact; link `docs/CANARY.md` and the CHE-199 lane), and two distinct rollback layers — (1) the GitHub Release body `Rollback target:` tag from R4 / `gh release list`, (2) host rollback via `deploy/linux/rollback.sh --to=previous|vendor|<git-sha>` (SHA-named install dirs, not GitHub tag names). CHANGELOG.md starts with `0.1.0` summarizing the M0–M4.2 foundation at release-note altitude.
**Patterns to follow:** tone/structure of `docs/MIGRATION.md` and `docs/CANARY.md`.
**Test scenarios:** Test expectation: none — documentation. Reviewed for consistency against the implemented workflow in the same PR.
**Verification:** Docs match the merged workflow behavior; links resolve.

---

## Scope Boundaries

**In scope:** version SSOT, manifest version field, tag-driven Release publication, runbook/changelog.

**Deferred to Follow-Up Work:**
- Cutting the actual `v0.1.0` tag and first Release — happens after this stack merges to `main` (operational step, same session when gates allow).
- Doctor/`/healthz` surfacing the semver (today they report SHA/digest; wiring the manifest `version` through doctor output belongs with CHE-214 follow-up).
- Fleet drift reporting against published releases (CHE-200).

**Outside this plan:** CHE-197 durability remainder, CHE-199 canary execution and rollback drill, CHE-200 fleet rings, vendor retirement (CHE-196 authority), PR #16 Daytona (M5).

## Risks & Dependencies

- **Stacked base churn:** #24/#25 may change under review (both currently `NO_REVIEWS` at the merge gate). Mitigation: rebase onto the live stack tip before push (standing repo practice), and onto `main` once they merge.
- **Workflow-file merge scope:** the PR touches `.github/workflows/`, so MisterWanted `gh pr merge` will be refused; squash with the `chefadmin-netizen` subshell token (known constraint).
- **Runner availability:** publish job runs on company `heavy` runners; a spending-limit or offline-runner failure is infra, not product — route around, do not weaken gates.
- **Tag-before-merge hazard:** tagging a PR head instead of the main merge commit would fail the ancestor gate by design; the runbook makes the ordering explicit.

## Verification Contract

- `npm test` green locally (includes new version-sync and manifest-version tests); no cargo/rustc invoked on the laptop — Rust proof rides CI (`cargo test --workspace --locked`, native artifact double-build) on the heavy runner.
- PR CI green on the exact head SHA.
- Post-merge: `v0.1.0` tag publishes a GitHub Release whose tarball sha256 matches the build-job artifact, with provenance body and rollback pointer.

## Definition of Done

- R1–R5 implemented and verified per unit verification.
- Stack merged in order (#24 → #25 → this PR) under exact-head green + independent review + P1 latch.
- `v0.1.0` Release published from the post-merge main commit, or — if merges are blocked by review findings — this PR merge-ready and the blocking findings reported.
