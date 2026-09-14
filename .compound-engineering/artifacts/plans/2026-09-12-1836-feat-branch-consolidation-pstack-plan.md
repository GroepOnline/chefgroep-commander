---
title: Branch consolidation via worktrees and stack procedure - Plan
type: feat
date: 2026-09-12
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# Branch consolidation via worktrees and stack procedure - Plan

## Goal Capsule

- **Objective:** Every `origin` remote is classified as leftover, preservation, parked unique work, or landable unique M4 work, and unique M4 behavior reaches `main` only through a latched operator squash.
- **Means:** Actor-split isolation plus a stack procedure: Joep uses linked worktrees outside the product root; Cloud checks out one PR head at a time on the agent VM; owners stop at STACK-READY; the operator lands after the exact-head latch (KTD1).
- **Authority:** `STRATEGY.md`, `docs/FOUNDATION.md`, `docs/WORKSPACE.md`, `docs/ROADMAP.md`, `CONCEPTS.md` (`exact-head latch`, `merge-gate`), Linear CHE-161 onward.
- **Execution profile:** Encode the uniqueness lever and isolation adapter first. Prove #90 and #94 STACK-READY on Cloud. Operator lands only those M4 surfaces. Hold unique M5 until a FOUNDATION unpark. Do not overlay recovery refs.
- **Stop if:** a squash would restart vendor Desktop Commander, mutate a live fleet daemon, overlay a `recovery/*` tree, enable the Compound Engineering or pstack plugin in tracked Cursor settings, nest `.worktrees/` inside the product Git root, or treat an empty M4 PR count as permission to merge M5.
- **Tail:** CHE-196 and CHE-200 stay operational after this source round. M5 unpark is a later decision. Remote prune waits until unique-diff versus named `origin/main` is empty.

---

## Product Contract

### Summary

Commander remotes are classified by two-dot unique-diff versus named `origin/main` and by the FOUNDATION landed table, not by ahead-count. Disjoint M4 work keeps independent pull requests. Coupled work serializes after the parent squash. Joep isolates with linked worktrees beside the product root. Cloud checks out one PR head at a time. The Cursor pstack plugin is not vendored and is not enabled in git.

### Problem Frame

Squash merges left dozens of remotes that still look “ahead” while their behavior already lives on `main`. Five ChefGroep drafts sit on `main` with no file overlap except the M5 trio’s root `package.json` lint and test glob fragments. Recovery copies still exist so that old patches which strip `expected_hash` or empty transaction tests are never replayed. Unadapted `cw` plus plugin-pstack cannot run on Cloud: `cw` is not on PATH, the parent of `/workspace` is not a writable worktree root, and Origin `gh stack` is not authenticated.

### Key Decisions

- Unique-diff uniqueness, not ahead-count, is the test that a remote still carries missing behavior. Governs R1, R2, R3.
- M4-aligned unique work may land; unique M5 fabric stays parked until an operator-recorded unpark. Linear status is not that unpark. Governs R6, R7, R8.
- Recovery refs stay preservation copies until hunk-by-hunk review. Governs R12, R13.

### Requirements

#### Uniqueness

- R1. A non-recovery remote is class A only when, on paths changed since merge-base with named `origin/main`, the two-dot diff still adds behavior `main` does not implement. Three-dot hunks and ahead-count are not uniqueness. A leftover FOUNDATION or a merged PR already marks landed or superseded stays class B even when three-dot diffs remain. A remaining diff that would delete `main`-owned lines is not class A.
- R2. Classification runs against live `origin` refs at execution time. The 2026-09-12 snapshot in Sources is orientation, not a frozen board.
- R3. Every remote is labeled class A (unique: land, park, or hold-without-PR), class B (squash leftover / superseded), or class C (`recovery/*` preservation). Hold-without-PR is a class A disposition, not a fourth class.

#### Isolation and evidence units

- R4. Joep isolates with registered linked worktrees under `../.worktrees/chefgroep-commander/` as `docs/WORKSPACE.md` already requires. Cloud checks out one PR head at a time on the agent VM, restores `docs/audit/egress-scan.json` before switching heads, and never adds worktrees under `/workspace`.
- R5. Stack procedure means one GitHub pull request is one exact-head evidence unit. Owners stop at STACK-READY. The operator lands. Tracked `.cursor/settings.json` does not enable Compound Engineering or pstack. No `pstack/` tree is added to this repository.
- R6. Disjoint unique work keeps independent pull requests. Coupled work waits for the parent squash on named `origin/main`, then remints both latch conjuncts on the new child head.

#### Landing and park

- R7. M4-aligned unique surfaces land in this order when their latch is complete: PR #90 (CHE-222) then PR #94 (CHE-165 native snapshots).
- R8. PR #93 (CHE-191), PR #92 (CHE-192), PR #91 (CHE-193), and `fix/daytona-computer-use-readiness` stay parked until an operator records an unpark in `docs/FOUNDATION.md` that cites CHE-196 and CHE-200 operational evidence. Linear status is not the unpark. Do not open a Daytona PR in this round.
- R9. A squash proceeds only with `merge-gate` SUCCESS and an independent APPROVE whose review commit OID equals the live `headRefOid`. GraphQL `reviewDecision` and combined status are not the latch.
- R10. Do not open a second pull request for a head that already has #90–#94. Keep those drafts until the land-or-hold decision for that head is executed.
- R11. If M5 is later unparked, #93 then #92 then #91 land serially. The surviving `package.json` lint string and test glob contain every fragment those three heads added.

#### Safety

- R12. Recovery refs are never rebased onto `main` and never overlayed as a tree. Dirty recovery patches that drop `expected_hash` or empty transaction tests stay historical.
- R13. Feature remotes are pruned only after class B proof (unique-diff empty versus named `origin/main`). Never force-remove a linked worktree whose dirty state is not this agent’s.
- R14. This round does not restart vendor Desktop Commander, migrate fleet hosts, or copy service secrets into child environments.
- R15. Cloud `gh` does not mint independent APPROVE on ChefGroep-authored PRs. Joep or another identity lands.
- R16. Linear autoclose is not acceptance. This round does not mark CHE-165, CHE-222, CHE-196, or CHE-200 Done, including after a latched squash.

### Actors

- A1. Joep (operator) — linked worktrees, STACK-READY intake, independent APPROVE via a non-author identity, squash.
- A2. Cloud or fleet agent — census, docs, Node and cargo gates, draft PR maintenance. Does not independent-APPROVE ChefGroep-authored heads.
- A3. Independent reviewer — another GitHub identity than the pull request author.
- A4. `merge-gate` — required CI job on the live head OID.

### Key Flows

- F1. Census
  - **Trigger:** Execution starts, or `origin` remotes drifted.
  - **Actors:** A2
  - **Steps:** Fetch named `origin/main`. Label `recovery/*` class C by name before any diff. Classify remaining remotes A/B by two-dot unique-diff and the FOUNDATION landed/superseded table. Attach existing PR numbers. Do not use ahead-count or three-dot hunks as uniqueness.
  - **Covered by:** R1, R2, R3
- F2. Independent M4 land
  - **Trigger:** Class A head overlaps nobody still-open and is M4-aligned.
  - **Actors:** A1, A2, A3, A4
  - **Steps:** Isolate. Prove unit tests. Wait for latch. Operator squash. Remaining unique heads rebuild on the new named `origin/main`.
  - **Covered by:** R6, R7, R9, R15
- F3. Parked fabric
  - **Trigger:** Head is CHE-191 / CHE-192 / CHE-193 / Daytona, or CHE-196 is still open.
  - **Actors:** A1, A2
  - **Steps:** Leave drafts open. Do not squash. Do not open a Daytona PR. Record hold on the census.
  - **Covered by:** R8, R10
- F4. Recovery preserve
  - **Trigger:** Ref name is `recovery/*` or FOUNDATION lists it as preservation.
  - **Actors:** A2
  - **Steps:** Label class C. Skip rebase, squash, and force-delete. Hunk review is follow-up, not this land round.
  - **Covered by:** R12, R13

### Acceptance Examples

- AE1. When `feat/async-execution-runtime` is eight commits ahead and eighteen behind, the classifier marks it class B because FOUNDATION already assigns the runtime to #65 and any remaining two-dot hunks would strip later `main` coordinator lines. Covers R1.
- AE2. When #91, #92, and #93 are squash-merged in parallel, root `package.json` keeps only the last writer’s `node --check` fragments and drops the others. Serial land after unpark is the remedy. Covers R11.
- AE3. When a recovery workspace patch is applied as a tree, `expected_hash` checks disappear and the transaction test file empties. Overlay is forbidden. Covers R12.
- AE4. When Cloud `gh` is the ChefGroep author session, it cannot mint the independent APPROVE conjunct. Squash waits for A1 or A3. Covers R9, R15.
- AE5. When CHE-199 is Linear Done and CHE-196 is Todo, M5 drafts stay parked until a FOUNDATION unpark cites CHE-196/CHE-200 operational evidence. Covers R8, R16.

### Success Criteria

- Every `origin` head has a class A/B/C label a colleague can re-run without this session. Unique M5 heads remain class A parked on purpose.
- Cloud leaves #90 and #94 STACK-READY with unit tests proven. Latched squash of #90 then #94 is operator follow-through, not an alternate success via documented latch miss.
- Recovery remotes and Joep’s dirty worktrees still exist after the round.
- Tracked Cursor settings still leave Compound Engineering disabled.

### Scope Boundaries

**In scope:** unique-diff census with tests, WORKSPACE/FOUNDATION isolation adapter, live board contract for #90–#94 and Daytona, latched land of #90 then #94, prune rules, CONCEPTS gap-fill.

**Deferred to Follow-Up Work:** Operator squash of STACK-READY #90 then #94. Serial land of #93 then #92 then #91 after a FOUNDATION unpark. Hunk-by-hunk recovery review before any `recovery/*` delete. CHE-196 / CHE-200 operational cutover. Closed-unmerged CI leftovers such as #87 after the classifier proves unique hunks. Whether `packages/evidence` is a core seam or a ChefShare/Brain extension.

**Outside this product’s identity:** Vendoring Cursor pstack. Enabling the native Compound Engineering plugin in git. Origin `gh stack` as the merge queue. Fleet vendor-off from this feature PR. Laptop cargo or Docker. Nested product Git roots.

### Sources / Research

- Live GitHub board 2026-09-12: open drafts #90, #91, #92, #93, #94, all `base: main`, MERGEABLE, 0 behind named `origin/main`. `main` `9455b88633b530b45d399f05889a613fa01b394e`.
- Unique paths: #90 gateway hop-auth; #94 `crates/commanderd/src/snapshot.rs`; #93 `packages/policy`; #92 `packages/targets` placement; #91 `packages/evidence`. Only overlap is root `package.json` among #91/#92/#93.
- `fix/daytona-computer-use-readiness` has no PR; unique `packages/targets/src/daytona.js` plus `tests/targets/provider.test.mjs`.
- Linear: CHE-199 Done; CHE-196 Todo; CHE-200 Todo; CHE-165 Todo; CHE-222 Todo.
- Merged leftovers with remaining ahead-count: oauth #88, ChatGPT app #83, foundation #81. Closed-unmerged: CodeQL budget #87.
- `docs/FOUNDATION.md` (ahead-count ≠ uniqueness; recovery overlay ban). `docs/WORKSPACE.md` (linked worktrees outside the product root). `docs/reviews/40-REVIEW.md` (never `worktree remove --force` on someone else’s dirty tree).
- Stale plan, do not resume in place: `.compound-engineering/artifacts/plans/2026-08-29-001-feat-land-remaining-prs-plan.md`.
- Generic `ce-worktree` default (`.worktrees/` inside the repo, gitignored) contradicts this repository’s WORKSPACE layout.

---

## Planning Contract

### Assumptions

- Cloud has no `cw` binary. Isolation on Cloud is sequential checkout of one PR head on the agent VM, not Joep’s `../.worktrees/` prefix and not a nested worktree under `/workspace`.
- Origin CLI is present and unauthenticated. Stay on `gh`. `gh stack` is not installed.
- `delete_branch_on_merge` is false. Feature remotes survive squash until U6.
- This Cloud `gh` identity cannot independent-APPROVE ChefGroep-authored PRs.
- Generated `docs/audit/egress-scan.json` may be rewritten by the Node suite and must be restored if dirty.
- GitHub Issues writes 403 on this token. Linear and `gh pr` reads work.
- CHE-199 Linear Done does not close CHE-196.

### Key Technical Decisions

- KTD1. Actor-split adapter. Joep uses WORKSPACE linked worktrees. Cloud checks out one PR head at a time on the agent VM and never adds worktrees under `/workspace`. The stack procedure in R5 is the landing procedure, not the Cursor pstack plugin and not a vendored tree. Chosen over running unadapted `cw` plus plugin-pstack on Cloud, over nesting `ce-worktree` `.worktrees/` inside `/workspace`, and over a writable-path fallback that could nest under the product checkout. Governs R4, R5.
- KTD2. Independent GitHub surfaces for disjoint M4 work (#90, #94). Serialize CHE-191 then CHE-192 then CHE-193 only after unpark. Chosen over one stacked Origin PR and over parallel squash of the M5 trio. Governs R6, R7, R8, R11.
- KTD3. Root `package.json` is a shared merge contract: union `node --check` paths and test globs. Last-writer-wins squash of #91/#92/#93 is a defect. Governs R11.
- KTD4. Operator lands. Cloud prepares tests and drafts. After any rebuild onto named `origin/main`, both latch conjuncts are reminted. Chosen over Cloud self-APPROVE and over rebase-merge. Governs R9, R15.
- KTD5. Census is a fixture-tested classifier in-repo. Live `gh` is an operator input, not an `npm test` network dependency. Governs R1, R2, R3.
- KTD6. Do not resume `.compound-engineering/artifacts/plans/2026-08-29-001-feat-land-remaining-prs-plan.md` in place. Its PR numbers are historical. Latch and M5-park rules still apply here as R8 and R9. Governs R2, R8.

### High-Level Technical Design

```mermaid
flowchart TB
  fetch[Fetch named origin/main]
  recovery{recovery/* name?}
  classC[Class C recovery]
  unique{Two-dot additive vs main or FOUNDATION leftover?}
  classA[Class A unique]
  classB[Class B leftover]
  m4{M4 aligned?}
  overlap{Overlaps another open head?}
  landInd[Independent PR then STACK-READY]
  stackWait[Serialize after parent squash]
  holdM5[Keep draft parked]
  preserve[Preserve skip rebase]
  prune[Prune after class B]
  fetch --> recovery
  recovery -->|yes| classC
  recovery -->|no| unique
  unique -->|additive unique| classA
  unique -->|leftover or delete main lines| classB
  classA --> m4
  m4 -->|yes| overlap
  m4 -->|no CHE-191..193 Daytona| holdM5
  overlap -->|no| landInd
  overlap -->|package.json trio| stackWait
  classB --> prune
  classC --> preserve
```

Independent M4 STACK-READY order: #90 then #94, sequential checkout on Cloud.
Parked fabric order after a FOUNDATION unpark: #93 then #92 then #91, each rebuilt on the new named `origin/main`.

### Alternative Approaches Considered

- Giant merge of every remote onto `main`. Rejected: recovery overlay and M5 park would be violated in one step.
- Uniqueness-driven serial land of CHE-191/192/193 this round to empty unique class A. Rejected: unique M5 parked on purpose until a FOUNDATION unpark.
- Vendor pstack / Origin stacks as the merge queue. Rejected: plugin must not land in git; Origin is unauthenticated here; one PR remains one latch unit anyway.
- Nested `ce-worktree` `.worktrees/` inside the product checkout. Rejected: `docs/WORKSPACE.md` forbids it; Cloud `/` is not a writable sibling root.
- Actor-split plus two-dot unique-diff census. Selected: matches WORKSPACE, FOUNDATION, and the exact-head latch.

### System-Wide Impact

- Linked worktree layout stays outside the product Git root. Generic skill defaults that gitignore `.worktrees/` inside the clone do not override WORKSPACE.
- Exact-head latch stays SHA-scoped. Child heads after a parent squash are new evidence.
- Linear status is not GitHub merge proof and not vendor-off proof.

### Risks & Dependencies

- Live board drift: re-run `gh pr list` and unique-diff before each land. Mitigation: R2.
- Parallel M5 squash drops lint fragments. Mitigation: R11, KTD3, hold until unpark.
- Force-remove of Joep’s dirty review worktree. Mitigation: R13, `docs/reviews/40-REVIEW.md`.
- Cloud APPROVE theatre. Mitigation: R15, KTD4.
- `cursor/*-8400` remotes touch `.cursor/settings.json`. They are never class A land candidates.

### Documentation / Operational Notes

- Update `docs/WORKSPACE.md` with the Cloud isolation clause and the stack-procedure stop at STACK-READY.
- Point `docs/FOUNDATION.md` at the classifier so ahead-count is not re-taught as uniqueness.
- Joep runs cargo-free. #94 native tests run on Cloud or CI.
- Shared gateway terminal stays loopback `127.0.0.1:18791` via `scripts/cloud-agent-gateway.sh` if a gateway test needs it.

---

## Implementation Units

### U1. Unique-diff census lever

- **Goal:** Operators can classify every `origin` ref as A, B, or C without treating ahead-count or three-dot hunks as uniqueness.
- **Requirements:** R1, R2, R3, R10, KTD5
- **Dependencies:** none
- **Files:** `scripts/classify-unique-refs.mjs`, `tests/provenance/unique-ref-census.test.mjs`, `docs/FOUNDATION.md`
- **Approach:**
  1. Label `recovery/*` class C by name before any diff.
  2. Class B when FOUNDATION or merged PRs #81, #83, #88 already mark the ref landed/superseded, or when two-dot `origin/main..ref` on merge-base-changed paths adds no behavior `main` lacks.
  3. Class A only for additive unique behavior. Fixture #90–#94 as class A and Daytona as class A hold-without-PR.
  4. Refuse class A when the remaining two-dot diff would delete `main`-owned lines.
  5. Keep live `gh` optional for attaching PR numbers. `npm test` uses fixtures only.
- **Execution note:** Start with failing fixtures that would mark oauth #88 or `feat/async-execution-runtime` class A from ahead-count or a non-empty three-dot patch.
- **Patterns to follow:** `tests/provenance/ce-overlay.test.mjs`, `tests/ci/merge-gate.test.mjs`, `docs/FOUNDATION.md` reconciliation table.
- **Test scenarios:**
  - Happy path: `feat/async-execution-runtime` is class B at eight ahead because FOUNDATION assigns the runtime to #65 and remaining hunks would strip later coordinator lines.
  - Happy path: oauth #88, ChatGPT #83, and foundation #81 are class B despite non-empty three-dot stats.
  - Happy path: fixture heads for #90 and #94 are class A and carry those PR numbers.
  - Edge: `recovery/20260911/execution-workspace-adapter-74bf5a88` is class C even if hunks look applicable.
  - Edge: `fix/daytona-computer-use-readiness` is class A hold-without-PR, not a missing-PR defect.
  - Error: classifier given an empty base name fails closed instead of comparing against HEAD.
  - Integration: FOUNDATION text still states that ahead-count is not uniqueness and names the classifier.
- **Verification:** Focused provenance tests pass. A re-run against live remotes is operator evidence, not the unit gate.

---

### U2. Operator isolation adapter

- **Goal:** Joep and Cloud follow one isolation contract without enabling plugins or nesting worktrees in the product root.
- **Requirements:** R4, R5, R13, R14, KTD1
- **Dependencies:** none
- **Files:** `docs/WORKSPACE.md`, `CONCEPTS.md`
- **Approach:**
  1. Document Joep’s linked worktrees under `../.worktrees/chefgroep-commander/`.
  2. Document Cloud as sequential checkout of one PR head on the agent VM, never `ce-worktree` inside `/workspace`, restore `docs/audit/egress-scan.json` before switching heads.
  3. State stack procedure: one PR, one latch, owners stop at STACK-READY, operator lands.
  4. State that `.cursor/settings.json` stays Compound Engineering disabled and pstack unlisted.
  5. Keep CONCEPTS entries for linked worktree, recovery branch, unique-diff uniqueness, and stack procedure aligned with R1 and R4.
  6. Cite `docs/reviews/40-REVIEW.md`: never force-remove another person’s dirty worktree.
- **Patterns to follow:** `docs/WORKSPACE.md` canonical layout; `AGENTS.md` Cursor Cloud isolation notes.
- **Test scenarios:**
  - Happy path: WORKSPACE forbids nested `.worktrees/` inside the product checkout and names the sibling directory.
  - Happy path: WORKSPACE says Cloud isolation is sequential checkout on the agent VM, not Joep’s prefix.
  - Edge: CONCEPTS defines linked worktree, recovery branch, unique-diff uniqueness, and stack procedure without naming plugin enablement as required.
  - Error: a sentence that tells agents to vendor `pstack/` or run `gh stack` is absent.
- **Verification:** Docs and glossary match KTD1. No tracked plugin enablement.

---

### U3. GitHub surface contract

- **Goal:** The five open drafts and the Daytona hold remain the only GitHub surfaces for those heads.
- **Requirements:** R8, R10, R16, KTD2, KTD6
- **Dependencies:** U1
- **Files:** `docs/FOUNDATION.md`, `tests/provenance/unique-ref-census.test.mjs`
- **Approach:**
  1. Record #90–#94 as existing surfaces. Do not open duplicates.
  2. Keep M5 drafts open and parked. Do not close them to “clean the board.”
  3. Leave Daytona without a PR. Comment hold only if an existing thread already expects it.
  4. Do not revive PR numbers from the 2026-08-29 landing plan.
- **Patterns to follow:** FOUNDATION closed-unmerged table; STRATEGY M5 park.
- **Test scenarios:**
  - Happy path: census fixtures list #90–#94 once each.
  - Edge: Daytona fixture has no PR number and class A hold-without-PR.
  - Error: a second fixture PR number for the same head fails the census test.
- **Verification:** `gh pr list` still shows those five drafts until the operator squashes #90/#94. No extra PRs for the same heads.

---

### U4. Prove M4 unique work STACK-READY

- **Goal:** CHE-222 hop-auth and CHE-165 native snapshots are STACK-READY with unit tests proven. Operator squash under the exact-head latch is follow-through, not this Cloud session’s merge.
- **Requirements:** R6, R7, R9, R14, R15, R16, KTD2, KTD4
- **Dependencies:** U1, U2, U3
- **Files:** existing PR heads only — `packages/gateway/src/server.mjs`, `packages/gateway/src/forward-auth-adapter.mjs`, `tests/gateway/forward-auth-adapter.test.mjs`, `tests/gateway/screenshot.test.mjs`, `docs/adr/ADR-0016-authenticate-screenshot-hops-before-remote-forward.md`, `crates/commanderd/src/snapshot.rs`, `crates/commanderd/Cargo.toml`, `Cargo.lock`, `docs/audit/CHE-165-FILES.md`
- **Approach:**
  1. Check out #90, prove it, restore `docs/audit/egress-scan.json` if dirty, then check out #94. Never two heads at once on Cloud.
  2. Prove #90 with gateway tests on that head, including caller-identity fail-closed. Prove #94 with commanderd snapshot tests on Cloud or CI, not Joep’s laptop.
  3. Stop at STACK-READY. Operator squash #90 first when latched, then rebuild #94 on named `origin/main` if required, then squash #94 when latched.
  4. Remint both latch conjuncts after any new push. Cloud does not APPROVE.
  5. This round does not mark Linear CHE-222 or CHE-165 Done, including after squash.
- **Execution note:** Treat each PR as its own evidence unit. Do not batch squash.
- **Patterns to follow:** `CONCEPTS.md` exact-head latch; #90 tests `machine.screenshot authenticates the caller before route lookup` and `a configured server bearer is not caller identity`; `crates/commanderd/src/snapshot.rs` tests.
- **Test scenarios:**
  - Happy path: on a gateway that already has a bearer configured, anonymous or missing identity returns `SCREEN_CAPTURE_AUTH_REQUIRED` before `has()`/forward/capture. The legacy `bearerConfigured` knob does not open the hop.
  - Happy path: an authenticated unknown `device_id` returns `UNKNOWN_DEVICE` without capture.
  - Happy path: the no-bearer AE2 case remains a regression, not CHE-222 proof by itself.
  - Happy path: native snapshot store round-trips a content-addressed pre-image on the #94 head.
  - Edge: a review whose commit OID is not the live `headRefOid` is not treated as the APPROVE conjunct.
  - Error: Cloud author session attempting self-APPROVE is not a completed latch.
  - Integration: after operator #90 squash, #94 still applies cleanly or is rebuilt and re-gated before squash.
- **Verification:** Cloud: STACK-READY heads plus focused gateway and cargo tests green. Operator: GitHub `merged` plus merged SHA. No vendor daemon restart.

---

### U5. Record the M5 `package.json` union

- **Goal:** The lint `--check` paths and test globs #91/#92/#93 each add are written down so a later unpark cannot last-writer-wins. This round does not squash those drafts.
- **Requirements:** R8, R11, KTD3
- **Dependencies:** U1
- **Files:** `docs/FOUNDATION.md`, `tests/provenance/unique-ref-census.test.mjs`
- **Approach:**
  1. Record the union fragments: policy `workload.js`/`ledger.js` checks, placement sources, evidence `index.js` check, `tests/evidence/*.test.mjs` glob, and `test:evidence`.
  2. Do not land #91, #92, or #93. Serial squash stays Deferred Follow-Up after a FOUNDATION unpark.
- **Patterns to follow:** current `package.json` `lint` chain; each M5 head’s additive fragment.
- **Test scenarios:**
  - Happy path: FOUNDATION or census fixtures list every union fragment from #91, #92, and #93.
  - Error: a fixture that keeps only one head’s lint string fails the union check.
  - Edge: M5 drafts remain open and parked.
- **Verification:** Union record exists. No M5 squash in this round.

---

### U6. Prune merged feature remotes

- **Goal:** Class B feature remotes disappear only after the classifier reports class B. Class C remains.
- **Requirements:** R3, R12, R13, KTD5
- **Dependencies:** U1
- **Files:** `docs/WORKSPACE.md`, `docs/FOUNDATION.md`, `tests/provenance/unique-ref-census.test.mjs`
- **Approach:**
  1. Delete a feature remote only when the classifier reports class B.
  2. Never delete `recovery/*` in this round.
  3. Never force-remove a linked worktree that still has foreign dirty files.
  4. `cursor/*-8400` remotes follow the same unique-diff rule; they are not land candidates when they touch tracked plugin settings.
  5. After a later operator squash of #90 or #94, re-run the classifier and prune those remotes once they become class B.
- **Patterns to follow:** `docs/WORKSPACE.md` recovery section; FOUNDATION preservation table.
- **Test scenarios:**
  - Happy path: classifier refuses prune recommendation for class C.
  - Happy path: class B leftovers such as oauth #88 are eligible without waiting for #90/#94 squash.
  - Error: class A hold-without-PR Daytona is not eligible.
  - Edge: a remote that still differs in `.cursor/settings.json` is not auto-pruned as empty.
- **Verification:** `recovery/*` refs still exist on `origin`. No worktree force-remove of foreign dirty state.

---

## Verification Contract

| Gate               | Command / signal                                                                                                                                               | Applies                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Quality            | `npm run lint`                                                                                                                                                 | Every code-touching unit                 |
| Node suite         | `COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test`                                                                                     | After U1                                 |
| Census focused     | `node --test tests/provenance/unique-ref-census.test.mjs`                                                                                                      | U1, U3, U5, U6                           |
| Overlay provenance | `node --test tests/provenance/ce-overlay.test.mjs`                                                                                                             | U2 must not break overlay contract       |
| #90 focused        | `npm run test:gateway` on that head, especially caller-identity tests in `tests/gateway/forward-auth-adapter.test.mjs` and `tests/gateway/screenshot.test.mjs` | U4                                       |
| #94 focused        | `cargo test --workspace --locked` plus commanderd snapshot tests on Cloud/CI                                                                                   | U4                                       |
| Rust workspace     | `cargo test --workspace --locked`                                                                                                                              | After checking out the #94 head          |
| Latch              | Named `merge-gate` SUCCESS and independent APPROVE `commit_id` equal live `headRefOid`                                                                         | Operator squash of U4                    |
| Land proof         | GitHub `merged` plus merged SHA                                                                                                                                | Operator follow-through                  |
| Egress artifact    | Restore `docs/audit/egress-scan.json` if the suite rewrote it                                                                                                  | Any Node suite run and every head switch |
| Runtime Node       | Node 22.22.1+ with `node:sqlite` FTS5. `/exec-daemon/node` is not acceptable                                                                                   | All Node gates                           |

Do not waive the search timeout test as machine-speed noise.

---

## Definition of Done

### Global

- Unique-diff classifier and fixtures exist. Ahead-count and three-dot leftover stats are not the uniqueness test in FOUNDATION or in tests.
- WORKSPACE states Joep worktrees, Cloud sequential checkout, and stack procedure without plugin enablement.
- Cloud left #90 and #94 STACK-READY with focused tests green. Operator squash remains follow-through.
- #91, #92, #93 remain parked drafts. The `package.json` union is recorded. No FOUNDATION unpark was invented.
- Daytona has no new PR. Recovery remotes remain. No foreign dirty worktree was force-removed.
- Class B leftovers may be pruned without waiting for #90/#94 squash.
- No vendor Desktop Commander restart. No fleet migration. No tracked pstack or Compound Engineering plugin enablement.
- Abandoned classifier experiments are not left beside the landed script.
- Linear CHE-165 / CHE-222 / CHE-196 / CHE-200 were not marked Done by this round.

### Per unit

| Unit | Done when                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------- |
| U1   | Census tests fail on ahead-count and three-dot leftover uniqueness and pass on two-dot plus FOUNDATION fixtures for A/B/C |
| U2   | WORKSPACE + CONCEPTS describe actor-split isolation and stack procedure                                                   |
| U3   | Fixtures name #90–#94 once; Daytona is class A hold-without-PR; no duplicate surfaces                                     |
| U4   | #90 then #94 are STACK-READY with hop-auth caller-identity and snapshot tests green; Cloud did not squash                 |
| U5   | Union fragments are recorded; M5 drafts still parked                                                                      |
| U6   | Class B leftovers eligible to prune; `recovery/*` intact                                                                  |
