---
title: 'Git truth restore then serial PR land - Plan'
date: 2026-09-02
type: fix
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
module: git-truth
tags:
  - commander
  - merge-gate
  - exact-head
  - worktrees
  - linear
problem_type: workflow_issue
---

# Git truth restore then serial PR land - Plan

**Target repo:** GroepOnline/chefgroep-commander (this git root).
**Wrapper workspace:** parent directory of this git root. It is not a product remote.

Product Contract preservation: ce-plan-bootstrap. Product Contract authored this run.

---

## Goal Capsule

- **Objective:** Make this checkout match remote Git truth, then land open PRs in a fixed serial order, then classify leftover local state, then align Linear with landed Git.
- **Authority:** Live refs and `CONCEPTS.md` (`merge-gate`, `exact-head latch`) outrank session snapshots. `tests/ci/merge-gate.test.mjs` outranks stale solution snippets that still mention a `baseline` job. GitHub merge state outranks Linear mood.
- **Execution profile:** One slice at a time. No parallel PR landing. No laptop `cargo` / `rustc`. No CI watch loops.
- **Stop conditions:** No force-push of `main`. No push of the wrapper `Initial commit`. No `git add` of a nested worktree. No squash without both latch conjuncts on the live head. No UDO or secret rotation.
- **Tail ownership:** `ce-work` owns parking, fast-forward, latch proof, squash, wrapper/stash/Linear closeout, and one scoped learning after verified land.

---

## Product Contract

### Summary

Restore Commander Git so local `main` equals `origin/main`, then land #49, #46, and #45 only under the exact-head latch, then clean wrapper/stashes/Linear. This is a truth-restore campaign, not a feature lane and not the 2026-09-01 ChefFactory/Brain/release plan.

### Problem Frame

The product checkout is four commits behind origin, with tracked dirt, a nested worktree inside the tree, CE artifacts, six mystery stashes, a wrapper git with no remote, and three open PRs. Combined commit status looks green while independent APPROVE may be missing. Linear still shows In Review items that Git may already have superseded.

### Requirements

#### Git truth

- R1. Tracked dirt on canonical `main` is parked on one local recovery branch before `main` moves.
- R2. Nested worktrees are never added to the product index.
- R3. The six existing stashes are inventoried in U1 and not applied until U8.
- R4. After parking, canonical `main` has no tracked modifications and no staged nested checkout.
- R5. Local `main` reaches `origin/main` by fast-forward only. No merge commit. No cherry-pick of the origin-ahead range.

#### PR landing

- R6. Open PRs are treated in order #49 then #46 then #45 unless a live file-overlap proof shows #45 must precede #46.
- R7. A PR squash happens only when named check-run `merge-gate` is `success` on the live `headRefOid` and an independent APPROVE has `commit_id` equal to that OID.
- R8. Combined commit status, GraphQL `reviewDecision`, and `kater_pr_gate` are not latch proof.
- R9. After each squash, local `main` fast-forwards to the new `origin/main`. The next PR re-proves R7 on its then-current head.

#### Local leftovers

- R10. The wrapper git is not a second product history. Its `Initial commit` is not pushed.
- R11. Every stash is classified against then-current `main`: drop, recovery branch, or linked PR/issue.
- R12. Linear In Review items match landed Git or a named remaining artifact. GitHub autoclose is not acceptance.

### Actors

- A1. Operator agent executing this plan in the product git.
- A2. Independent reviewer identity (INTERIM ChefGroep login for MisterWanted-authored lands). Not the PR author.

### Key Flows

- F1. Park dirt, then fast-forward `main`.
- F2. Prove latch, squash one PR, fast-forward `main`, repeat.
- F3. Hold a PR when either latch conjunct is missing. Do not skip ahead to keep the queue moving.

### Acceptance Examples

- AE1. Given canonical `main` is dirty and a nested worktree sits under `worktrees/`, when parking finishes, then `git status` shows a clean `main` and `git worktree list` still names the #45 tree outside the product index. Covers R1, R2, R4.
- AE2. Given local `main` is a strict ancestor of `origin/main`, when restore finishes, then `HEAD`, `origin/main`, and the fetched tip are the same OID and `git status` is clean. Covers R5.
- AE3. Given #49 has `merge-gate` success and an empty reviews list, when landing is evaluated, then the PR is held. Covers R7, R8, F3.
- AE4. Given `npm test` or Husky rewrites `docs/audit/egress-scan.json` only in `scanned_at`, when a slice claims a clean tree, then that file matches `HEAD`. Covers R4, R5.
- AE5. Given #49 has squashed, when #46 is evaluated, then latch proof is read on #46's live head, not on the pre-#49 snapshot. Covers R9.

### Scope Boundaries

- In scope: this Commander product git, its worktrees, the wrapper parent, Commander Linear project status vs Git.
- Out of scope: ChefFactory PRs, Brain MCP, vendor-off canary, tagged release, M5 fabric, UDO.
- Deferred to Follow-Up Work: cherry-pick parked `docs/CONVERGENCE.md` onto a dedicated docs PR after U3–U5. Do not fold that hunk into #49/#46/#45.

---

## Planning Contract

### Key Technical Decisions

- KTD1. Serial slices. (session-settled: user-directed — chosen over parallel PR work: latch invalidates the next head after each squash, and the user forbade parallel.)
- KTD2. Fast-forward restores `main`. Squash lands PRs. (session-settled: user-directed — chosen over merge-commit or cherry-pick of the four origin-ahead commits: those commits already exist on origin; unique local state is dirt, not unique commits.)
- KTD3. Latch proof is Checks API `name==merge-gate` plus reviews API `APPROVE.commit_id == headRefOid`. Live `ci.yml` aggregator needs `quality`, `node-tests`, `node-compat`, `native`, `security`, `artifact-smoke`. Ignore solution docs that still say `needs: [baseline]`.
- KTD4. Move the nested #45 worktree out of this git root before parking. Selective add only. Never `git add -A` while `worktrees/` is untracked here.
- KTD5. Post-FF health is Node-only: `npm run lint`, `node --test` on `tests/ci/*.test.mjs`, `npm run check:convergence`. Full `npm test` rewrites `docs/audit/egress-scan.json` via `scripts/scan-donor-egress.mjs`. Restore that file if it changes. No laptop cargo.
- KTD6. Keep order #49 → #46 → #45. Research found no overlapping files and all three already base on `0df44f2`. #49 README naming open PRs is accepted staleness after later lands.
- KTD7. Wrapper `.gitignore` ignores `repo/`. Commit wrapper metadata only. No remote. No push of `74bb34c`. (session-settled: user-directed — chosen over treating the wrapper as a second product history.)
- KTD8. Existing stashes stay untouched until U8 except `stash list` / `stash show`. (session-settled: user-directed — chosen over early stash apply or drop.)
- KTD9. Missing independent APPROVE is a hold, not a skip. INTERIM `chef-approve-independent` may mint A2's APPROVE. It does not replace `merge-gate`.

### Assumptions

- A-park. Recovery branch name is `recovery/git-truth-20260902`, local-only, not pushed.
- A-move. Nested `worktrees/pr45-review-fixes-20260901` moves to the wrapper `worktrees/` sibling already used by #46/#49.
- A-46-json. #46 worktree dirt in `docs/audit/egress-scan.json` is generated `scanned_at`. Restore it. Do not commit it. The file is not in the #46 GitHub diff.
- A-update. If GitHub requires #46/#45 up to date after #49, update the branch, then re-run R7 on the new OID. Still squash. Do not fast-forward the PR branch onto `main`.
- A-convergence. Parked `docs/CONVERGENCE.md` returns only via the deferred docs PR.
- A-linear. After lands, comment the squash citation on a Linear issue only when that PR already names it. Do not mark Done without that link. #49 is docs-only.

### High-Level Technical Design

Serial campaign with hold gates. Each squash moves `origin/main` and kills prior latch evidence on remaining PRs.

```mermaid
flowchart TD
  park[U1 park dirt] --> ff[U2 FF main]
  ff --> p49[U3 PR 49 latch]
  p49 -->|missing APPROVE or merge-gate| hold49[Hold. Do not skip]
  p49 -->|both conjuncts| s49[Squash 49 + FF main]
  s49 --> p46[U4 restore egress JSON + relatch]
  p46 -->|head moved or missing conjunct| hold46[Hold]
  p46 -->|valid| s46[Squash 46 + FF main]
  s46 --> p45[U5 ledger + live-head latch]
  p45 -->|APPROVE on old OID| hold45[Hold]
  p45 -->|valid| s45[Squash 45 + FF main]
  s45 --> stale[U6 copyedit branch]
  stale --> wrap[U7 wrapper]
  wrap --> stash[U8 stashes]
  stash --> linear[U9 Linear]
```

### Implementation Constraints

- Do not run `cargo`, `rustc`, or `npm run doctor:cloud-agent` on laptop `joep`.
- Do not `gh pr checks --watch` or poll Checks more than a one-shot snapshot per PR per slice.
- Do not `--no-verify` commits. If Husky rewrites `docs/audit/egress-scan.json`, restore it after the hook.
- Do not `git worktree remove --force` a tree this campaign does not own.

### Sequencing

U1 → U2 → U3 → U4 → U5 → U6 → U7 → U8 → U9.
U3–U5 each depend on the previous slice's `main == origin/main` gate.
Do not start U3 until U2's triple-OID gate holds.

### Sources and Research

- `CONCEPTS.md` — `merge-gate`, `exact-head latch`.
- `STRATEGY.md` — latch metric.
- `tests/ci/merge-gate.test.mjs` — live seven-job aggregator.
- `.compound-engineering/artifacts/solutions/conventions/merge-gate-is-not-review-decision-or-combined-status.md` — proof method still valid; embedded `baseline` job graph is stale.
- `.compound-engineering/artifacts/plans/2026-09-01-001-fix-chefgroep-convergence-release-plan.md` — different campaign. Do not resume it.
- Session snapshot: local `main` `1bcbd70` is an ancestor of `origin/main` `0df44f2`. Re-verify at U2.

---

## Implementation Units

### U1. Park canonical dirt without losing work

**Goal:** Canonical `main` is clean enough to fast-forward, with every wanted change on one local recovery branch.
**Requirements:** R1, R2, R3, R4. KTD4, KTD8. A-park, A-move.
**Dependencies:** none.
**Files:**

- `docs/CONVERGENCE.md` (park)
- `.cursor/skills/chefgroep-commander-compound-engineering/SKILL.md` (park)
- `.compound-engineering/artifacts/plans/2026-09-01-001-fix-chefgroep-convergence-release-plan.md` (park)
- `.compound-engineering/artifacts/plans/2026-09-02-001-fix-git-truth-restore-plan.md` (park if still untracked)
- `.auto/.gitkeep` (park)
- `docs/audit/egress-scan.json` (restore-to-HEAD if Husky rewrites it)
- `worktrees/pr45-review-fixes-20260901/` (move, never add)
  **Approach:**

1. Inventory `git status`, `git stash list`, and `git worktree list`. Record stash subjects only. Do not apply or drop.
2. Move the nested #45 worktree to the wrapper `worktrees/` sibling per A-move. Confirm `git worktree list` no longer points inside this git root.
3. Create `recovery/git-truth-20260902` from current `main`. Selective add of the park files only.
4. Return to `main`. Confirm no tracked modifications. Untracked `worktrees/` must be gone after the move.
5. If Husky rewrote `docs/audit/egress-scan.json`, restore it to `HEAD`.
   **Patterns to follow:** CE dirt stays off product PRs. One lane per worktree.
   **Test scenarios:**

- Happy path: after park, `git status` on `main` is clean and the recovery branch contains `docs/CONVERGENCE.md`.
- Edge: `worktrees/` is absent from `git ls-files` and from `git status`.
- Error: an attempted `git add` of the nested worktree is refused and no gitlink appears.
  **Execution note:** This is packaging of local state. Prefer `git status` / `git worktree list` proof over unit tests.
  **Verification:** `git status` clean on `main`. Recovery branch exists locally. Six stashes still present. #45 worktree still listed, outside this root.

### U2. Fast-forward `main` to origin

**Goal:** Local `main` equals remote truth at the fetched tip.
**Requirements:** R5. KTD2, KTD5. Covers AE2, AE4.
**Dependencies:** U1.
**Files:** `docs/audit/egress-scan.json` (restore-to-HEAD if KTD5 smoke rewrites it). Incoming origin range currently includes `.husky/pre-commit`, `.codefactor.yml`, `tests/ci/precommit-hook.test.mjs`.
**Approach:**

1. Fetch `origin`.
2. Verify current `main` is an ancestor of `origin/main`. Stop if not. Settled fast-forward cannot apply.
3. Fast-forward `main` only.
4. Run KTD5 Node smoke. Restore `docs/audit/egress-scan.json` if it diffs.
   **Test scenarios:**

- Happy path: `HEAD` equals `origin/main` after fast-forward.
- Error: a dirty tracked file blocks fast-forward. Return to U1 rather than merge.
- Integration: `tests/ci/precommit-hook.test.mjs` and `tests/ci/merge-gate.test.mjs` pass on the new tree without cargo.
  **Execution note:** Smoke-first. Do not treat a passing snapshot from `1bcbd70` as proof of the new tip.
  **Verification:** `git status` clean. `main == origin/main`. Tip SHA recorded. Node smoke green.

### U3. Land PR #49 under latch or hold

**Goal:** Squash #49 only if R7 holds on `ab1d44b` or the then-current head, then fast-forward local `main`.
**Requirements:** R6, R7, R8, R9. KTD3, KTD6, KTD9. Covers AE3, AE5.
**Dependencies:** U2.
**Files:** GitHub #49 touches `README.md` only. Local worktree is wrapper `worktrees/docs-truth-sync-20260902`.
**Approach:**

1. Read live `headRefOid`. Confirm base freshness against post-U2 `origin/main`.
2. Query commit-scoped check-runs for `merge-gate`. Query reviews for independent APPROVE on that OID.
3. If either conjunct is missing, hold. Do not squash. Do not start #46 to bypass the hold.
4. If both hold, squash. Cite the PR number, not the pre-squash SHA. Fast-forward local `main` to the new origin tip.
   **Test scenarios:**

- Happy path: both conjuncts match live head, squash succeeds, local `main` matches new origin.
- Error: empty reviews list while `merge-gate` is success. Hold. Combined CodeRabbit status is ignored.
- Integration: after squash, #46/#45 latch snapshots from before U3 are treated as stale.
  **Test expectation:** none for README-only product behavior. Latch proof is the verification.
  **Verification:** Either held with named missing conjunct, or mergedAt set and local `main == origin/main`.

### U4. Repair #46 worktree dirt, then decide merge

**Goal:** Remove generated `egress-scan.json` dirt, re-prove R7, squash only if valid.
**Requirements:** R6, R7, R9. KTD5, KTD6. A-46-json, A-update. Covers AE4, AE5.
**Dependencies:** U3.
**Files:**

- `docs/audit/egress-scan.json` (restore in wrapper `worktrees/pr46-first-party-final`)
- PR paths already on the branch: `.cursor/environment.json`, `.cursor/mcp.json`, `AGENTS.md`, `docs/CLOUD_AGENT.md`, `tests/ci/cloud-agent-environment.test.mjs`
  **Approach:**

1. In the #46 worktree, restore `docs/audit/egress-scan.json` if it differs from the branch HEAD.
2. Confirm the GitHub diff still does not contain that JSON.
3. If GitHub requires an update after #49, update, wait for new `merge-gate` on the new OID, then require a new independent APPROVE.
4. Squash only when R7 holds. Fast-forward local `main`.
   **Test scenarios:**

- Happy path: restored JSON, latch on live head, squash.
- Edge: `scanned_at` only change. Restore. Head OID unchanged.
- Error: committing the JSON would move the head and kill an existing APPROVE. Do not commit it.
- Integration: `tests/ci/cloud-agent-environment.test.mjs` remains the product proof. Do not run `doctor:cloud-agent` on the laptop.
  **Verification:** Worktree has no unexpected tracked dirt. Latch snapshot bound to live head. Merged or explicitly held.

### U5. Validate #45 ledger, then land or hold

**Goal:** Confirm execution-ledger invariants on the live #45 tree and squash only under R7 on that head.
**Requirements:** R6, R7, R9. KTD3, KTD6.
**Dependencies:** U4.
**Files:** `packages/audit/**`, `packages/jobs/**`, `packages/policy/**`, `packages/protocol/schema/v1.json`, `packages/gateway/src/remote-router.mjs`, matching tests under `tests/audit/`, `tests/jobs/runtime-ledger.test.mjs`, `tests/policy/`, `tests/protocol/`. Worktree after U1 lives under wrapper `worktrees/`.
**Approach:**

1. Compare live `headRefOid` to post-U4 `origin/main`. Update if required per A-update.
2. Run Node audit, jobs (`tests/jobs/runtime-ledger.test.mjs`), policy, and protocol tests in that worktree. No cargo.
3. Treat review `commit_id` values on older SHAs as dead. Body SHA citations are not proof.
4. Squash only when R7 holds on the live head. Fast-forward local `main`.
   **Test scenarios:**

- Happy path: `schema_version === 1` ledger tests pass, latch matches live head, squash.
- Edge: structurally invalid persistence is rejected without rewrite.
- Error: APPROVE exists only on an older OID. Hold.
- Integration: route adapter stays `commander-http`. No implicit placement.
  **Execution note:** Run ledger tests in the #45 worktree, not on canonical `main`.
  **Verification:** Ledger tests green on the live tree. Latch bound to that OID. Merged or held.

### U6. Classify the copyedit branch

**Goal:** Keep or museum-tag `ag-edit/copyedit-and-latch-anchor` without a 50-commit rebase.
**Requirements:** R11 analog for branches. KTD6.
**Dependencies:** U5.
**Files:** unique commit currently touches `AGENTS.md` only. Worktree is wrapper `worktrees/ag-edit-copyedit-and-latch-anchor`.
**Approach:**

1. Three-dot diff against then-current `main`.
2. If the hunk is superseded by `CONCEPTS.md` plus #46 `AGENTS.md`, museum-tag and delete the local branch after the worktree is removed.
3. If unique latch wording is still missing on `main`, open a fresh branch from current `main` with that hunk only. Do not rebase the old history.
   **Test scenarios:**

- Happy path: unique diff is `AGENTS.md` only and is superseded. Branch removed after tag.
- Error: a 50-commit rebase is not attempted.
  **Test expectation:** none. Classification record is the proof.
  **Verification:** Branch gone or a new one-commit PR from current `main`. No rebase of the 50-behind history.

### U7. Normalize the wrapper workspace git

**Goal:** Wrapper is a local container. Product git remains the only product history.
**Requirements:** R10. KTD7.
**Dependencies:** U2. Prefer after U5 so product HEAD is stable, per the user order.
**Files:** wrapper `.gitignore`, wrapper `AGENTS.md`. Never wrapper `repo/`.
**Approach:**

1. Confirm product `main` is clean and matches origin.
2. Add `repo/` to wrapper ignore rules. Keep `worktrees/` ignored.
3. Stage wrapper metadata only. Do not add `repo/`.
4. Do not add a GitHub remote. Do not push.
   **Test scenarios:**

- Happy path: wrapper status does not list `repo/` as untracked source.
- Error: `git add` of `repo/` would create a gitlink. That add is refused.
  **Test expectation:** none. Wrapper `git status` is the proof.
  **Verification:** No gitlink. No remote. Product git unchanged.

### U8. Sanitize the six stashes

**Goal:** No stash remains mystery state.
**Requirements:** R11. KTD8.
**Dependencies:** U7, and current `main` after U5.
**Files:** inspect via stash show. Known subjects: CHE-215 CE READMEs, egress-scan timestamps, fake-tunnel-client mode, `packages/mcp-compat/src/search-core.js`, `.gitignore` CE dirt.
**Approach:**

1. `stash show` each against then-current `main`. Do not `stash apply` onto `main`.
2. Drop timestamp-only egress JSON and empty fixture mode if superseded.
3. If unique product hunks remain, create a recovery branch from `main` and apply there, not on `main`.
4. Link any kept recovery branch to the matching issue/PR or record it as orphaned local recovery.
   **Test scenarios:**

- Happy path: each stash is dropped or moved to a named recovery branch.
- Error: apply on clean `main` is not used.
  **Test expectation:** none.
  **Verification:** `git stash list` is empty, or every remaining entry has a written owner.

### U9. Align Linear with landed Git

**Goal:** In Review reflects remaining review/merge artifacts, not stale mood.
**Requirements:** R12. A-linear.
**Dependencies:** U3–U5 decisions (merged or held).
**Files:** none in git. Linear project ChefGroep Commander.
**Approach:**

1. Match CHE-196, CHE-189, CHE-165 to actual remaining PRs, merge SHAs, or runtime evidence.
2. Treat CHE-221–CHE-224 as one screenshot cluster.
3. Comment squash citations where a PR already named the issue. Do not mark Done without that link plus remaining-work check.
4. Do not promote Todo/Backlog unless Git/runtime now justifies it.
   **Test scenarios:**

- Happy path: an In Review issue either cites a live PR head or is moved off In Review with a Git reason.
- Edge: screenshot cluster stays one judgment.
- Error: GitHub autoclose is not treated as acceptance.
  **Test expectation:** none. Linear state vs `gh pr view` is the proof.
  **Verification:** No In Review issue without a concrete review or merge artifact. Tracker matches Git.

---

## Verification Contract

Global gates, in order:

1. After U1: canonical `git status` clean. Nested worktree not in this root.
2. After U2: `main == origin/main`. KTD5 Node smoke green. `docs/audit/egress-scan.json` matches `HEAD`.
3. Before each squash: commit-scoped `merge-gate` success and independent APPROVE on that OID.
4. After each squash: local `main` fast-forwarded. Previous PR latch snapshots discarded.
5. End: R10–R12 hold. Wrapper has no product remote. Stashes explained. Linear matches Git.

Laptop cargo is never a gate. `native` green on CI is required for `merge-gate`, and is read from check-runs, not rebuilt here.

---

## Definition of Done

Commander is converged for this campaign when:

- Product `main` equals `origin/main`.
- Canonical tree has no unknown tracked dirt.
- Nested worktree is not inside this git root.
- Stale `ag-edit/copyedit-and-latch-anchor` is classified.
- Every stash is classified.
- Each of #49, #46, #45 is merged under R7 or explicitly held with the missing conjunct named.
- Linear In Review matches those Git facts.
- Wrapper is not a second product history.
- Abandoned recovery experiments are not left in canonical `main`.

Per-unit done is the Verification line on each U-ID.

---

## Risks and Dependencies

- #49 reviews were empty at plan time. U3 may block the whole serial queue until A2 approves. That is correct under KTD9.
- #45 reviews at plan time did not match live `16242af`. U5 will likely hold until a new APPROVE.
- Husky on origin after U2 runs `npm test`, which dirties egress JSON. Restore is mandatory after any hook.
- MisterWanted squash of workflow files needs `workflow` scope. None of #49/#46/#45 currently touch `.github/workflows/`. Re-check if an update commit adds them.
- The 2026-09-01 convergence-release plan remains a different campaign. Do not execute it from this file.
