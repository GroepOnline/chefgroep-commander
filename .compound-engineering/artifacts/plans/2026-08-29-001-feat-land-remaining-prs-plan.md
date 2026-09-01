---
title: Land remaining Commander PRs toward M4 - Plan
type: feat
date: 2026-08-29
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# Land remaining Commander PRs toward M4 - Plan

## Execution update — 2026-08-30

- #31 merged as `b77e260ca1ea0f4b9aa5a066602d70459798be07`; the satellite now targets the canonical checkout.
- #26 was already merged as `761a3e7`; #23 merged as `604e448fd0107563de87e3f932407bbb4c688c55`.
- #24 is rebased onto that main. The malformed-ledger cutover gaps were resolved and the PR landed on 2026-08-30 as merge commit on `main`, final head `2639591f7b579c0af25471ac112e6b38bc4a74c8` (PR #24 closed, merged_at `2026-08-30T17:14:24Z`). The historical fix candidate `18fba5ab0b0739617b252f698ade80bbf3873127` is superseded; it documents the early validation work, not the merged head.
- #25 remains downstream of #24 and must be rebased once #24's final head lands. #16 remains draft-parked for M5.
- The requirements and old SHAs below are the implementation-ready snapshot that governed the landing start, not current PR status.

## Goal Capsule

- **Objective:** Empty the M4-critical open-PR queue on GroepOnline/chefgroep-commander. Overlay and screenshot P3 land on `main`. Native search, health, and artifacts land in stack order. Daytona stays parked.
- **Authority:** `STRATEGY.md`, `docs/ROADMAP.md` (M4 before M5), `docs/ARCHITECTURE.md`, `CONCEPTS.md` (`merge-gate`). Landing uses chef-pr-landing: exact-head `merge-gate` + independent APPROVE on that OID. No fleet apply.
- **Stop if:** a squash would apply vendor-off or mutate a live fleet daemon; `merge-gate` is not SUCCESS on the live head; independent APPROVE commit OID does not match the live head.
- **Tail:** CHE-199 canary, CHE-200 fleet, CHE-197 kill/ghost remainder, unparking CHE-190.

---

## Product Contract

### Summary

This round ships existing pull requests. It does not start new product lanes. Success is merged SHAs on GitHub plus Linear left honest (autoclose is not M4 acceptance).

### Problem Frame

Six open PRs block a clean M4 board. Two sit on `main` and can land without the native stack. Three are a stack that rewrites child heads after each parent squash. Daytona is M5, dirty against `main`, and collides on ADR-0008 numbering.

### Requirements

- R1. Overlay PR #31 is squash-merged only when independent APPROVE and `merge-gate` SUCCESS cover head `0a4b1f3` (or the then-current head after a docs push).
- R2. Screenshot P3 PR #26 is squash-merged only when `merge-gate` SUCCESS covers head `c1e9088` (MisterWanted APPROVE already names that OID).
- R3. Native search PR #23 lands on `main` before #24 and #25. Prior DISMISSED reviews do not count.
- R4. After each parent squash, child unique commits rebase onto the new `main`. New head gets new `merge-gate` and a new independent APPROVE. GraphQL `reviewDecision=APPROVED` is not the latch.
- R5. PR #25 squash uses a ChefGroep token with `workflow` scope because it touches `.github/workflows/release-artifact.yml`.
- R6. Daytona PR #16 is not merged in this round. Convert to draft and leave CHE-190 off the M4 board. Unpark later as ADR-0009 (main already has ADR-0008 screen capture).
- R7. CHE-197 and CHE-199 stay open until their own acceptance. Child autoclose of CHE-213/214/215 is not vendor-off.
- R8. CHE-165 stays In Review. Merged search-core (#29) is not native search plus transactional FS.
- R9. No `ce-babysit-pr` watch, no `gh pr checks --watch`, at most one status snapshot per PR per landing pass.
- R10. Tracked overlay yaml stays CLI-portable: `work_engine_mode: off`, no `cross_model_peer`, no grok-cli. After #31 merges, retarget the Commander CE satellite symlink from the worktree to the canonical checkout.

### Actors

- A1. Dirigent (current session) — inspects heads, rebases, squash-merges under the latch, updates Linear when GitHub autoclose lies.
- A2. Independent reviewer — another identity than the PR author. #31 (MisterWanted author) uses `chef-approve-independent`. ChefGroep-authored PRs use MisterWanted APPROVE.

### Key Flows

- F1. Independent `main` land: #31 then #26. They do not overlap. Cashing #26's exact-head APPROVE before the M4 stack avoids burning that APPROVE on a later rebase.
- F2. M4 stack: freeze children → squash #23 → rebase #24 and #25 onto new `main` → serial squash #24 then #25 with re-bind after each.
- F3. Park #16: draft + comment that M5 waits on M4; no rebase during this round.

### Acceptance Examples

- AE1. When #26 head is still `c1e9088` and `merge-gate` is SUCCESS on that OID, squash proceeds. After merge, GitHub `merged` SHA is the proof, not the push.
- AE2. When #23 squash deletes the head branch, #24 and #25 must not be merged until they rebase onto new `main` and show a new head OID with matching APPROVE.
- AE3. When `chef-gh pr merge` refuses #25 with workflow-scope GraphQL, retry squash in a ChefGroep `GH_TOKEN=$(gh auth token --user chefadmin-netizen)` subshell. Never `gh auth switch`.

### Scope Boundaries

**In scope:** the six open PRs listed in Sources, `STRATEGY.md`, overlay satellite retarget after #31, Linear honesty for CHE-165/197/199/190.

**Deferred to Follow-Up Work:** CHE-199 vendor-off canary, CHE-200 fleet, CHE-197 remainder beyond #23–#25, unpark #16 with ADR rename and `ci.yml` rebase.

**Outside this product's identity:** UDO product runtime, laptop daemons, enabling grok-cli.

---

## Planning Contract

### Assumptions

- Spec-flow reported `merge-gate` SUCCESS on #31 `0a4b1f3` and #23 `b59d743`. Re-read the live head before each squash. Do not chain `gh pr checks`.
- #24/#25 GraphQL `reviewDecision=APPROVED` is stale versus live heads `84ab588` / `bbac5f7`.
- `tests/screen/*.test.mjs` is not in GitHub `baseline`. Local `npm run test:screen` is evidence for #26, not a ruleset gate.
- Kater MCP session may be down this run. Latch proof is GitHub review OID + required `merge-gate` job on that SHA.

### Key Technical Decisions

- KTD1. Land #31, then #26, then #23→#24→#25, then park #16. Chosen over landing #26 after the M4 stack: #26 already has exact-head APPROVE on `c1e9088`; #31 overlaps neither; #23 needs a fresh APPROVE anyway. Governs R1, R2, R3, R6.
- KTD2. Exact-head APPROVE is the review `commit_id` matching `headRefOid`. GraphQL `reviewDecision` may be empty or stale. Governs R4.
- KTD3. Squash-merge only. Rebase-merge rewrites SHAs and breaks the latch and `release-artifact.yml` `head.sha`. Governs R4.
- KTD4. Discard in-flight `release-artifact.yml` SUCCESS after a rebase. That workflow does not cancel in-progress runs. Governs R4.
- KTD5. Overlay remains `work_engine_mode: off` with no tracked `cross_model_peer`. `(session-settled: user-directed — chosen over grok-cli / cursor-agent farm: Pi must not pick up Cursor's thing)`. Governs R10.

### High-Level Technical Design

```mermaid
sequenceDiagram
  participant D as Dirigent
  participant G as GitHub
  participant S as Stack 23-24-25
  D->>G: Latch+squash #31 overlay
  D->>G: Latch+squash #26 screenshot
  D->>S: Rebase #23 onto new main
  D->>G: Latch+squash #23
  D->>S: Rebase #24 and #25 onto new main
  D->>G: Latch+squash #24
  D->>G: ChefGroep workflow-scope squash #25
  D->>G: Draft-park #16
```

### Product Contract preservation

Product Contract unchanged (bootstrap this run; no upstream requirements-only file).

---

## Implementation Units

### U1. Overlay #31 latch and squash

**Goal:** Overlay runtime is on `main` with STRATEGY and this plan included if still unpushed.

**Requirements:** R1, R9, R10, KTD5

**Dependencies:** none

**Files:** `STRATEGY.md`, `.compound-engineering/config.yaml`, `.cursor/skills/chefgroep-commander-compound-engineering/SKILL.md`, `tests/provenance/ce-overlay.test.mjs`, `AGENTS.md`

**Approach:**

1. Push any remaining overlay docs on `docs/ce-runtime-setup`.
2. Independent APPROVE via `chef-approve-independent` covering the live head OID.
3. Squash only when `merge-gate` SUCCESS is on that same OID.
4. After merge, retarget the portable Commander CE satellite symlink and `compound-engineering-meta` `satellites.repo` to the canonical checkout (not the overlay worktree).

**Patterns to follow:** `tests/provenance/ce-overlay.test.mjs`; `.compound-engineering/artifacts/solutions/tooling-decisions/ce-work-engine-is-not-cursor-grok.md`

**Test scenarios:**

- Provenance: `node --test tests/provenance/ce-overlay.test.mjs` still 10/10 on the merged tree.
- After merge, GitHub shows `merged: true` for #31; live `main` contains `.cursor/skills/chefgroep-commander-compound-engineering/SKILL.md`.
- Satellite `extends: compound-engineering-meta` and line count ≤80.

**Verification:** Merged SHA on GitHub. Home symlink no longer points at the deleted worktree path.

---

### U2. Screenshot P3 #26 squash

**Goal:** CHE-220 residual is on `main` while its exact-head APPROVE still matches.

**Requirements:** R2, R9, KTD1, Covers AE1.

**Dependencies:** U1 (order only; no file overlap)

**Files:** `tests/screen/capture.test.mjs`, `tests/gateway/screenshot.test.mjs`, `tests/gateway/remote-router.test.mjs`, `packages/gateway/src/server.mjs`

**Approach:** Confirm head is still `c1e9088` and MisterWanted APPROVE `commit_id` equals that OID. Squash. Do not wait on `tests/screen` in GitHub baseline.

**Execution note:** Isolated worktree on `joep12/che-220-screenshot-p3-residual`. Do not dirty the overlay worktree.

**Test scenarios:**

- Local: `npm run test:screen` and `npm run test:gateway` on that worktree before squash if the tree is dirty; skip if tree is clean and merge-gate already covers the head.
- After merge, CHE-220 may autoclose; leave CHE-221–224 as the PR body describes. Do not mark CHE-202 Done twice.

**Verification:** Merged SHA. Head `c1e9088` is an ancestor of `main` via squash (message/PR number), not a rebase-merge rewrite.

---

### U3. Native search #23 on new main

**Goal:** CHE-213 native search ownership is on `main`.

**Requirements:** R3, R4, R7, R8, KTD2

**Dependencies:** U1, U2

**Files:** `crates/commanderd/src/search.rs`, `tests/jobs/native-search.test.mjs`, `tests/jobs/node-search-fallback.test.mjs`, `tests/golden/files-search.test.mjs`, `docs/audit/CHE-213-NATIVE-SEARCH.md`

**Approach:** Rebase unique commits onto live `main` (now includes overlay + screenshot). Keep `package.json` `tests/screen` glob from main. Independent MisterWanted APPROVE on the new head. Squash.

**Execution note:** No local `cargo`. Rust proof is CI `cargo test --workspace --locked`.

**Test scenarios:**

- `node --test tests/jobs/native-search.test.mjs`
- `node --test tests/jobs/node-search-fallback.test.mjs`
- `node --test tests/golden/files-search.test.mjs`
- Fail-closed: missing `COMMANDER_COMMANDERD_BIN` does not silently use Node search when native is selected.

**Verification:** Merged SHA. CHE-213 may Done via autoclose. CHE-165 and CHE-197 stay open.

---

### U4. Runtime health #24 after #23

**Goal:** CHE-214 doctor/health diagnostics land on `main`.

**Requirements:** R4, KTD2, KTD4

**Dependencies:** U3

**Files:** `tests/jobs/runtime-health.test.mjs`, `tests/deploy/doctor-health.test.mjs`, `deploy/linux/doctor-health.mjs`, `docs/audit/CHE-214-RUNTIME-HEALTH.md`

**Approach:** After U3 squash, rebase #24 onto new `main`. Discard any `release-artifact` SUCCESS from the old head. New APPROVE + `merge-gate` on the new OID, then squash.

**Test scenarios:**

- `node --test tests/jobs/runtime-health.test.mjs`
- `node --test tests/deploy/doctor-health.test.mjs`

**Verification:** Merged SHA. Do not treat pre-rebase APPROVE on `51e434d` as latch.

---

### U5. Native artifacts #25 with workflow-scope squash

**Goal:** CHE-215 immutable commanderd artifacts land on `main`.

**Requirements:** R4, R5, Covers AE3, KTD4

**Dependencies:** U4

**Files:** `tests/deploy/native-artifact.test.mjs`, `tests/deploy/artifact-migration.test.mjs`, `.github/workflows/release-artifact.yml`, `docs/audit/CHE-215-NATIVE-ARTIFACTS.md`

**Approach:** Rebase onto post-#24 `main`. Squash with ChefGroep workflow token. Local Node tests only; artifact compile stays on the self-hosted workflow.

**Test scenarios:**

- `node --test tests/deploy/native-artifact.test.mjs`
- `node --test tests/deploy/artifact-migration.test.mjs`
- Merge attempt as MisterWanted fails with workflow GraphQL; ChefGroep subshell succeeds on the same head OID.

**Verification:** Merged SHA. CHE-198 stays Done; CHE-199 stays Todo.

---

### U6. Park Daytona #16

**Goal:** M5 fabric is off the landing board without a fake merge.

**Requirements:** R6, R7

**Dependencies:** none (may run parallel with U1)

**Files:** `docs/adr/ADR-0008-sandbox-provider-target-fabric.md` (on the Daytona branch only; do not land)

**Approach:** Convert #16 to draft. Comment: dirty vs `4dc8ce0`, ADR-0008 number clash with screen-capture ADR on main, M5 after CHE-199. Linear CHE-190 stays In Review or Backlog, not Done.

**Test expectation:** none — park only.

**Verification:** #16 `isDraft: true`. No merge. No fleet/canary apply.

---

## Verification Contract

- Overlay: `node --test tests/provenance/ce-overlay.test.mjs`
- Screenshot (local, not baseline): `npm run test:screen` and `npm run test:gateway` in an isolated #26 worktree
- Search: `node --test tests/jobs/native-search.test.mjs` plus golden files-search after #23 rebase
- Health: `node --test tests/jobs/runtime-health.test.mjs` and `tests/deploy/doctor-health.test.mjs`
- Artifacts: `node --test tests/deploy/native-artifact.test.mjs` (no laptop cargo)
- Latch: required check name `merge-gate` on the live `headRefOid`; independent APPROVE `commit_id` equals that OID
- Proof of land: GitHub `merged` + merged SHA, not a worker summary

## Definition of Done

- #31 and #26 merged. #23, #24, #25 merged in that order or still blocked only on a documented latch miss on the live head.
- #16 draft-parked. CHE-199 and CHE-197 not marked Done by this round.
- `STRATEGY.md` on `main` via #31.
- Commander CE satellite symlink targets the canonical checkout after #31 merge.
- No vendor daemon changed. No laptop cargo. No check-watch loop.

---

## Risks & Dependencies

- Parent squash while child CI runs leaves a green artifact job on a dead SHA (KTD4).
- #23 rebase after #26 may conflict in `package.json`. Keep the screen glob from `main`.
- MisterWanted cannot squash #25. Plan a ChefGroep subshell before that unit, not after a failed merge theatre.
- Linear GitHub-autoclose will mark CHE-213/214/215 Done. Re-read CHE-197/199 after the stack.

## Sources & Research

- Open PR snapshot (2026-08-29): #31 `0a4b1f3` CLEAN no reviews; #26 `c1e9088` CLEAN + MisterWanted APPROVE on that OID; #23 `b59d743` CLEAN; #24 `84ab588` stale GraphQL APPROVED; #25 `bbac5f7` stale GraphQL APPROVED; #16 DIRTY.
- `.github/workflows/ci.yml` jobs `baseline` + `merge-gate`.
- `CONCEPTS.md` merge-gate. `docs/ROADMAP.md` M4 before M5.
- Overlay learning: `.compound-engineering/artifacts/solutions/tooling-decisions/ce-work-engine-is-not-cursor-grok.md`
