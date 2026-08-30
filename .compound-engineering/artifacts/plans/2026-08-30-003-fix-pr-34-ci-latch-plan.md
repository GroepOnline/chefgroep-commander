---
title: PR 34 exact-head latch and fail-closed fleet device identity - Plan
type: fix
date: 2026-08-30
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
origin: .compound-engineering/artifacts/plans/2026-08-30-002-feat-complete-m4-sequence-m5-plan.md
---

# PR 34 exact-head latch and fail-closed fleet device identity - Plan

## Goal Capsule

- **Objective:** Keep pull request 34 on `feat/m4-outcome-a-canary-gates` as the only ship vehicle. Make CHE-200 assignment evaluation fail closed when device identity is missing. Do not treat a cancelled or stale GitHub check as a reason to weaken `merge-gate`.
- **Authority:** `.github/workflows/ci.yml`, `scripts/fleet-assignment.mjs`, `docs/fleet-assignment.schema.json`, origin plan `.compound-engineering/artifacts/plans/2026-08-30-002-feat-complete-m4-sequence-m5-plan.md` (U7, R9).
- **Execution profile:** Reproduce the Node deploy slice of baseline locally. Fix fail-closed gaps in the assignment evaluator. Leave cargo/native CI to the self-hosted runner. Do not open a second PR.
- **Stop conditions:** Stop before vendor service mutation, canary cutover, fleet apply, force-push to main, or any CI change that skips `baseline` success. Stop if the only remaining latch item is independent APPROVE with no product defect.

## Product Contract

### Summary

Origin Outcome A already added canary and fleet gate scripts on PR 34. This plan does not re-open U2-U4 or Outcome B. It closes a fail-closed hole: `evaluateAssignment` can pass a matching digest with an empty `device_id` even though the schema requires `device_id`. It also binds operators to exact-head `merge-gate` SUCCESS rather than a cancelled check from `concurrency.cancel-in-progress`.

Product Contract preservation: new R-IDs for this slice only; origin R8-R10 and U6-U8 stay untouched.

### Problem Frame

A PR snapshot on `4765984` showed `baseline` and `merge-gate` FAILURE. The same Actions run later completed SUCCESS on that SHA after job retry. First-job logs were empty. Workflow concurrency uses `cancel-in-progress: true`, so an overlapping push can cancel baseline; `merge-gate` uses `if: always()` and fails unless `needs.baseline.result` is `success`. That is latch-correct, not a skip-CI signal. Separately, fleet assignment tests never assert missing `device_id`.

### Requirements

- R1. Required `merge-gate` stays a hard AND of named `baseline` SUCCESS on the live PR head. Cancelled or failed baseline must not be treated as green. Do not delete, skip, or mock baseline steps to pass.
- R2. Fleet assignment evaluation fails closed when `device_id` is missing, blank, or not a string. A matching digest must not promote without a device identity.
- R3. Canary and fleet harnesses must not mutate vendor services or apply host installs. Flags that stop vendor remain reject-and-fail.
- R4. This work stays on PR 34 / `feat/m4-outcome-a-canary-gates`. Feedback-sweep state, `state.yml.lock`, and `docs/audit/egress-scan.json` stay out of the product commit.

### Actors

- A1. Operator reading GitHub checks for the exact-head latch.
- A2. Fleet planner feeding `scripts/fleet-assignment.mjs` JSON entries.

### Flows

- F1. Operator sees a red `merge-gate` while baseline was cancelled. They wait for or inspect a completed baseline on the same head SHA. They do not change `ci.yml` to treat cancelled as success.
- F2. Planner submits an assignment entry with empty `device_id`. Evaluator returns fail, `promotion_blocked` true, and a stable reason code. Exit status is non-zero when run as CLI.

### Acceptance Examples

- AE1. Given `needs.baseline.result` is `cancelled` or `failure`, when `merge-gate` runs, then it exits 1. Covers R1.
- AE2. Given desired and observed digests match and health is healthy, when `device_id` is omitted or `""`, then `evaluateAssignment` result is fail and promotion is blocked. Covers R2.
- AE3. Given `--stop-vendor` on canary parity, when the harness runs, then it fails closed and `vendor_service_mutated` stays false. Covers R3.

### Scope Boundaries

- In: `scripts/fleet-assignment.mjs`, `tests/deploy/fleet-assignment.test.mjs`, schema comments only if a required key description is wrong, local Node `tests/deploy` reproduction.
- Out of scope: Outcome B live canary (origin U6), fleet apply (origin U8), CHE-197 remainder, new GitHub PR, weakening `.github/workflows/ci.yml`, cargo tests on laptop `joep`.
- Deferred to Follow-Up Work: independent exact-head APPROVE (latch, not this diff); origin U5 doctor/MIGRATION file-list remainder.

## Planning Contract

### Assumptions

- Inferred: the snapshot red checks were a cancelled or retried baseline, not a standing product failure on `4765984`, because the same run later reported baseline and merge-gate success. If local `tests/deploy` is red, that inference is void and U1 fixes the product failure first.
- Laptop `joep` does not run `cargo test`. Native baseline steps stay CI-owned.

### Key Technical Decisions

- KTD1. Stay on existing PR 34 rather than opening a CI-fix branch. (session-settled: user-directed — chosen over a new PR: the canary-gates product PR is already the ship vehicle)
- KTD2. Do not execute CHE-199/CHE-200 host mutation in this run. (session-settled: user-directed — chosen over starting Outcome B: origin stop conditions and PR body)
- KTD3. Do not commit feedback-sweep artifacts or dirty egress-scan JSON. (session-settled: user-approved — chosen over bundling CE dirt: overlay dirt stays out of this product PR)
- KTD4. Enforce `device_id` in `evaluateAssignment`, not only in JSON Schema docs. Schema is not executed at runtime today. Governs R2.

### Sequencing

U1 before any `ci.yml` thought experiment. U2 only if U1 finds a real baseline Node failure beyond device identity.

## Implementation Units

### U1. Fail-closed fleet device identity

**Goal:** Assignment evaluation cannot promote without a non-empty string `device_id`.

**Requirements:** R2, R3, R4, KTD1, KTD3, KTD4

**Dependencies:** none

**Files:** `scripts/fleet-assignment.mjs`, `tests/deploy/fleet-assignment.test.mjs`

**Approach:** Reject missing, non-string, or whitespace-only `device_id` with a stable reason such as `missing_device_id`. Keep existing offline and native digest mismatch reasons. Do not call vendor or install scripts.

**Execution note:** Add or extend the unit test first so the empty-`device_id` case is red, then implement the check.

**Test scenarios:**

- Happy path: existing matching native verified entry with `device_id: "dev-1"` still passes.
- Edge: `device_id` omitted, `null`, `""`, or `"   "` fails with `promotion_blocked` true.
- Error: CLI with a fixture missing `device_id` exits 2.
- Integration: `node --test tests/deploy/fleet-assignment.test.mjs` and `node --test tests/deploy/canary-parity.test.mjs` stay green.

**Verification:** New test fails before the check exists and passes after. `requiredSchemaKeys` still lists `device_id`.

### U2. Reproduce Node deploy baseline; fix only if red

**Goal:** If `tests/deploy` (and only those Node files this PR added) fail locally, fix the root cause without weakening CI.

**Requirements:** R1, R3, KTD2

**Dependencies:** U1

**Files:** `scripts/canary-parity.mjs`, `tests/deploy/canary-parity.test.mjs`, `scripts/fleet-assignment.mjs`, `tests/deploy/fleet-assignment.test.mjs` (only if a failure points here). Not `.github/workflows/ci.yml`.

**Approach:** Run `node --test tests/deploy/*.test.mjs`. If green after U1, do not change `ci.yml`. If red, fix the harness or test, not timeouts-only.

**Test scenarios:**

- Happy: deploy tests pass in isolation.
- Error: a real assertion failure is fixed at the cause; CI steps remain mandatory.

**Verification:** Deploy Node tests pass. No `ci.yml` skip or mock.

## Verification Contract

- `node --test tests/deploy/fleet-assignment.test.mjs`
- `node --test tests/deploy/canary-parity.test.mjs`
- `node --test tests/deploy/*.test.mjs`
- Do not run `cargo` on laptop `joep`. Do not loop `gh pr checks`.

## Definition of Done

- U1 device-identity fail-closed is tested and implemented.
- U2 either found deploy tests green after U1 or fixed a real failure without weakening CI.
- Diff stays on PR 34. No sweep lockfiles. No Outcome B.
- Abandoned experimental code is removed from the tree.
- Independent APPROVE and squash-merge are outside this plan's code DoD.
