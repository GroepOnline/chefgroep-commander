---
title: Complete Commander M4 and sequence M5 - Plan
type: feat
date: 2026-08-30
deepened: 2026-08-30
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# Complete Commander M4 and sequence M5 - Plan

## Goal Capsule

- **Objective:** Land remaining M4 source under the exact-head latch and machine-readable canary/fleet gates (Outcome A). Prove vendor-off only under separate operational authority (Outcome B). Open M5 only after Outcome B closes CHE-196. Latched merges are not M4 completion.
- **Authority:** `README.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/ROADMAP.md`, `docs/UPSTREAM-BASELINE.md`, Linear CHE-161 onward, and live authenticated GitHub evidence.
- **Execution profile:** Outcome A lands native-health/artifact remainder, CHE-197 boundary work, and canary/fleet gating substrate without host mutation. Outcome B executes canary cutover and fleet promotion only under explicit operational authorization.
- **Stop conditions:** Stop before any vendor-service mutation, canary cutover, fleet rollout, or retirement without explicit operational authorization. Stop a merge when the exact-head latch is incomplete. Outcome A does not complete M4 or unpark M5.
- **Tail ownership:** Daytona, target fabric, placement, and ChefApp expansion remain parked until CHE-196 is complete. Commander identity, capability, and evidence contracts used by ChatGPT and local agents stay in M4 (A5 / R8); they are not parked.

---

## Product Contract

### Summary

This plan finishes the replacement-critical M4 path without treating merged code, stale approvals, or administrative status as runtime proof. Outcome A is repository-complete plus gates. Outcome B is live CHE-199/CHE-200/CHE-196 and is not implied by starting `ce-work`. It also reconciles the remaining M1 contract and keeps M5 parked until Outcome B.

Product Contract preservation: changed R1 (split merge vs runtime identity), R10 (exceptions), R11 (freeze CHE-165), added R14 (dual-client canary); R8-R10 remain Outcome B.

### Problem Frame

`main` is healthy and substantially ahead of the 2026-08-29 landing plan, but the project is not vendor-off. Native search and screenshot hardening are merged. Runtime health and native artifact activation remain open as a stack. Linear still contains stale In Review children, and several documents still describe already-landed search as transitional.

The largest planning risk is scope inflation. M4 requires a first-party, fail-closed production replacement and deterministic rollback. It does not require deleting every first-party JavaScript adapter. Native process/search/session/job/task authority must be complete where CHE-197 requires it. Transactional files, snapshots, and audit stay CHE-165-owned first-party Node for M4; they are in-contract behavioral seams, not a CHE-199 fail class that expands CHE-197. If a drill finds a replacement-blocking file gap, open a new issue and hold CHE-196.

### Verified Status Snapshot

| Surface              | Verified state                                                                                           | Evidence / implication                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Git                  | Live GitHub `main` = `e96624f9cce958a06ea9bb6fa23d5e8cc3ff0cb0` (CHE-214 squash). Local repo is updated. | Never use an unfetched local ref as latch or canary SHA.                                                                                               |
| Main CI              | CI and Immutable runtime artifact on `e96624f` must be re-read at execution time                         | Source/CI proof only; not canary proof.                                                                                                                |
| Milestones           | M0 100%, M1 75%, M2 100%, M3 100%, M4 73%, M5 4%                                                         | Administrative completeness; not vendor-off proof.                                                                                                     |
| PR #24 / CHE-214     | Merged 2026-08-30. Squash on main `e96624f`.                                                             | U1 remaining work is merge-evidence recording only. Latched PR-head OID is not the runtime artifact selector.                                          |
| PR #25 / CHE-215     | Open, restacked on `e96624f`, head `faa76968781345db27fac4bfcf4c98a4210b1d51`, mergeable                 | Remaining work is new CI and artifact evidence on exact head `faa7696`. A raw GitHub APPROVE matches that head, but independent credential-B authority remains separately governed by GRO-1593. |
| PR #26 / CHE-220-224 | Merged as `761a3e7`; body and commits implement CHE-220 through CHE-224                                  | Linear CHE-221 through CHE-224 remain In Review; reconcile to source-landed, not Done.                                                                 |
| PR #32               | Open, clean, head `d18f440`; checks green, no reviews                                                    | Its “landed PR truth” content is already aging and must be refreshed or superseded before landing.                                                     |
| PR #33               | Open, clean, head `0d3c4dd`; checks green, no reviews                                                    | Independent docs lane; requires its own exact-head latch if retained.                                                                                  |
| PR #16 / CHE-190     | Open draft; keep parked. Recheck `mergeable_state` at execution time.                                    | Historical approvals do not cover this head.                                                                                                           |
| Linear               | 32 completed, 9 started, 4 unstarted, 5 backlog issues                                                   | CHE-165, CHE-214/215 and screenshot children require truth reconciliation; CHE-199/200 remain Todo.                                                    |
| Worktrees            | Many clean and dirty historical worktrees exist; canonical checkout has only untracked `worktrees/`      | Preserve first. Cleanup is follow-up work after branch/PR ownership is classified.                                                                     |

### Requirements

#### Truth and merge authority

- R1. Every merge uses an exact-head latch: named `merge-gate` SUCCESS plus an independent APPROVE whose review commit OID equals the live PR head. That PR-head OID is merge evidence only. Canary and fleet (F3, R8, R9) may promote only the post-merge main tree SHA or the release artifact digest produced from that squash, stored as a separate runtime identity.
- R2. Historical reviews, GraphQL `reviewDecision`, combined status, and green runs on older heads never substitute for R1.
- R3. Repository docs and Linear states must distinguish merged source, exact-head CI, canary evidence, fleet evidence, and vendor retirement.
- R4. Screenshot children CHE-220 through CHE-224 are reconciled from merged PR #26 evidence instead of remaining indefinitely In Review. Reconciliation writes a named source-landed Linear state plus merge evidence links. It forbids Done/complete until each issue’s own acceptance evidence exists, and cannot count toward R8, R9, or R10.

#### M4 completion

- R5. PR #24 lands before PR #25; #25 is restacked onto the post-#24 `main` and receives new CI, artifact, and review evidence.
- R6. CHE-197 closes only after process/search/session/job/task ownership and restart reconciliation meet its acceptance criteria; first-party adapter-only JavaScript is not treated as vendor dependence.
- R7. Production-native selection fails closed on missing, corrupt, wrong-device, wrong-architecture, or incompatible state and artifacts.
- R8. CHE-199 proves the full replacement contract on one authorized non-critical canary in four ordered phases: side-by-side parity, rollback rehearsal, temporary vendor-off operation, and restoration/final-state confirmation.
- R9. CHE-200 promotes only the CHE-199-proven artifact/config/policy tuple through assignment-ledger cohorts with explicit mixed-version compatibility, drift, offline-host, rollback, soak, concurrency, and abort criteria.
- R10. CHE-196 is complete only when every supported online host’s execution path is first-party Commander. Named exceptions are allowed solely for offline or explicitly unsupported hosts that AE6 already excludes from success counts. Exceptions must not leave a supported online host on a vendor execution path. R12 stays gated on this R10.

#### M1 and M5 boundaries

- R11. CHE-165 is reconciled around current ownership: native search is landed; transactional files and snapshot/revert are first-party Node-owned; any native-port remainder is recorded explicitly rather than silently folded into CHE-197.
- R12. M5 does not block M4. PR #16 and CHE-189 through CHE-194 stay parked until R10 is satisfied.
- R13. M5 reuses Commander identities, capabilities, target contracts, and evidence references; it does not create a second execution backend or expose provider details to callers.
- R14. CHE-199 (Outcome B) is incomplete unless ChatGPT and at least one local agent exercise the same replacement actions against one Commander contract. Optional ingress unavailability must not fail Commander health. Reach those clients via stdio, loopback Streamable HTTP, or an already documented private ingress adapter; fail closed if `COMMANDER_HOST` is not loopback.

### Actors

- A1. **Dirigent:** coordinates repository, GitHub, Linear, and evidence without conflating their states.
- A2. **Independent reviewer:** supplies exact-head review evidence under a credential identity distinct from the PR author.
- A3. **Canary operator:** performs explicitly authorized vendor stop, first-party proof, and rollback on one non-critical target.
- A4. **Fleet operator:** promotes through rings only after CHE-199 and records drift/offline/rollback state.
- A5. **Agent client:** ChatGPT plus at least one local agent validates tool/action/context parity against the same Commander contract.

### Key Flows

- F1. **Landing flow:** record #24 merge evidence, regenerate exact-head CI/artifact/APPROVE on the live #25 head, then merge #25.
- F2. **Truth flow:** compare merged GitHub evidence with Linear and docs, resolve stale states, and keep runtime proof separate from administrative closure.
- F3. **Canary flow:** stage exact-SHA artifact, prove side-by-side parity, stop vendor on the authorized canary, exercise the first-party contract, roll back, and re-run smoke.
- F4. **Fleet flow:** classify hosts, promote by ring, stop on failed evidence, preserve rollback, then retire vendor dependencies only after convergence.

### Acceptance Examples

- AE1. Given PR #24 is already merged from latched head `2639591` to squash `e96624f`, when an implementer still treats AE1 as an open merge block, then U1 is evidence-recording only.
- AE2. Given any prior #25 APPROVE on `45f78bf` or head `6062ac5`, when live head is `faa7696` on base `e96624f`, then those reviews are void; regenerate CI, artifact, and APPROVE on `faa7696`.
- AE3. Given native mode is required, when the binary, artifact profile, ledger, or device affinity is invalid, then health/doctor and execution fail closed instead of selecting Node silently.
- AE4. Given PR #26 is merged and its commits cover CHE-220 through CHE-224, when Linear still says In Review, then the issues are reconciled to merged evidence without claiming live desktop validation that did not run.
- AE5. Given CHE-199 has no explicit operational authorization, when repository preparation is complete, then execution stops before changing the canary vendor service.
- AE6. Given a rollout ring contains an offline host, when the ring is evaluated, then the host is reported as offline/exception and is never counted as successfully migrated.

### Scope Boundaries

#### In scope

- Outcome A: record #24 merge evidence; land #25 from the live restacked head; reconcile docs/Linear; close genuine CHE-197 gaps; build machine-readable CHE-199/CHE-200 gates. No host mutation.
- Outcome B (separate operational authority): execute CHE-199 canary and CHE-200 fleet promotion. This campaign’s `ce-work` stops before Outcome B state mutation.
- Reconcile current docs, Linear state, and open docs PRs with merged/runtime evidence.
- Close genuine CHE-197 contract gaps without widening M4 into a blanket language rewrite. Keep CHE-165 files/snapshots/audit as first-party Node.

#### Deferred to Follow-Up Work

- Classify and safely prune historical worktrees and rescue branches after open PR ownership is settled.
- Expand M5 into full implementation units after U9 unpark stub lands and CHE-196 closes (Outcome B). Assign the next unused ADR number in that follow-up plan.
- Native transactional file/snapshot/audit ownership if CHE-165 or a new issue explicitly requires it after a replacement-blocking file gap; do not fold into CHE-197.

#### Outside this product's identity

- Vendor hosted remote, Supabase, telemetry, public daemon ports, regex-as-sandbox, automatic upstream merges, unbounded agent loops, and Kater tool explosion.
- Fleet or vendor-service mutation from a feature PR.

---

## Planning Contract

### Assumptions

- The authenticated `chef-gh` snapshot and Linear connector results from 2026-08-30 are the current live control-plane evidence. Anonymous web verification cannot access the private repository.
- The current checks on #24 and #25 are inspection evidence only. This planning run did not execute tests.
- First-party Node files/snapshots/audit are allowed through CHE-199 only when their behavior is within the replacement contract and no configured-native path silently falls back.
- Operational authorization for CHE-199 and CHE-200 is not implied by approval of repository changes or by starting `ce-work` on this plan.
- PR #32 may be refreshed, superseded, or closed; its title is not authority over current truth.

### Key Technical Decisions

- KTD1. **Exact-head evidence is conjunctive.** Require named `merge-gate` SUCCESS and an independent APPROVE whose review commit OID equals the live PR head on that same head; UI summaries are hints only. Governs R1-R2.
- KTD2. **Land the native stack serially.** #24 is merged. Rebuild remaining #25 unique changes onto post-squash `main` if a later restack is needed, verify the new base contains #24 and the unique diff is preserved, then re-run all #25 gates on the live head. Governs R5.
- KTD3. **Production-native is a capability boundary, not a language purity rule.** Native process/search/session/job/task authority and fail-closed selection are mandatory; first-party adapter-only JS may remain when explicitly documented and canary-proven. Governs R6-R7 and R11.
- KTD4. **Runtime evidence outranks administration.** GitHub merge, Linear status, docs, CI, canary, and fleet evidence are separate typed facts. No one fact implies another. Governs R3-R4 and R10.
- KTD5. **Canary and rollout are distinct authorities.** Repository work prepares deterministic operations; live vendor stop and fleet promotion require explicit operator authorization at execution time. Governs R8-R10.
- KTD6. **M5 stays behind a hard gate.** Daytona and generalized target fabric remain draft/backlog until CHE-196 is complete. Governs R12-R13.

### High-Level Technical Design

#### Landing and evidence sequence

```mermaid
sequenceDiagram
  participant D as Dirigent
  participant G as GitHub
  participant L as Linear and docs
  participant C as Canary
  participant F as Fleet
  D->>G: Record PR 24 merge evidence
  D->>G: Exact-head latch and squash PR 25
  D->>L: Reconcile M1 and M4 truth
  D->>C: Prepare exact-release parity evidence
  C->>C: Authorized vendor-off and rollback drill
  C->>F: Machine-readable green handoff
  F->>F: Canary, small batch, supported fleet
  F->>L: Retirement evidence closes M4
```

#### M4 lifecycle

```mermaid
stateDiagram-v2
  [*] --> SourceReady
  SourceReady --> NativeReady: PR 24 merged and PR 25 landed
  NativeReady --> CanaryPrepared: CHE-197 boundary and evidence harness green
  CanaryPrepared --> VendorOffProven: authorized CHE-199 pass and rollback
  VendorOffProven --> FleetPrepared: CHE-200 gates without host mutation
  FleetPrepared --> FleetConverging: authorized CHE-200 host promotion
  FleetConverging --> M4Complete: supported fleet and exceptions evidenced
  M4Complete --> M5Unparked
  NativeReady --> Blocked: native or rollback gate fails
  CanaryPrepared --> Blocked: authorization or parity gate missing
  FleetPrepared --> Blocked: ledger or ring-gate incomplete
  FleetConverging --> Blocked: ring health, drift, or rollback fails
  Blocked --> NativeReady: repository defect fixed
  Blocked --> CanaryPrepared: operational gate restored
  Blocked --> FleetPrepared: fleet gate restored
  Blocked --> FleetConverging: ring restored
```

#### Ownership decision for remaining JavaScript

```mermaid
flowchart TB
  A[Remaining JavaScript seam] --> B{Required replacement action?}
  B -->|No| C[Keep adapter-only and document owner]
  B -->|Yes| D{Configured native path exists?}
  D -->|No| E[Assign explicit native remainder]
  D -->|Yes| F{Fails closed and has parity evidence?}
  F -->|Yes| C
  F -->|No| G[Fix before CHE-199]
  C --> H[Verify through canary contract]
  E --> H
  G --> H
```

### System-Wide Impact

- **Agents:** ChatGPT and local agent clients must see equivalent device identity, capabilities, files/search state, task lifecycle, and structured results.
- **Security:** No public daemon exposure, secret inheritance, unexpected egress, or vendor callback may enter the cutover path.
- **Operations:** Version, source SHA, artifact digest, service state, native mode, drift, and rollback target become first-class evidence.
- **Governance:** Exact-head review, CI, Linear, canary, and fleet status stay separately auditable.
- **Developers:** Compatibility adapters remain understandable; stale “transitional” labels are removed or narrowed to their actual ownership seam.

---

## Implementation Units

### U1. Record runtime-health merge evidence

**Goal:** Close CHE-214 administrative truth from merged PR #24 without re-merging.

**Requirements:** R1-R3, R5, KTD1-KTD2

**Dependencies:** none

**Files:** `docs/audit/CHE-214-RUNTIME-HEALTH.md`, `README.md`, `docs/ROADMAP.md`

**Approach:** Record the latch tuple that already merged: PR #24, latched head `2639591`, squash `e96624f`, named required checks, independent reviewer identity, and APPROVE commit OID. Do not treat `2639591` as the canary artifact selector.

**Patterns to follow:** `CONCEPTS.md` exact-head latch; existing audit docs from merged screenshot work.

**Test scenarios:**

- Exact-head latch archive: review commit OID and `merge-gate` SHA both equal the merged #24 head `2639591`, distinct from squash `e96624f`.
- Docs: CHE-214 is merge evidence, not canary proof.

**Verification:** CHE-214 has merge evidence and is not promoted to canary proof. U2 proceeds on live #25.

### U2. Restack and land native runtime artifacts

**Goal:** Merge PR #25 as a post-#24, exact-head native artifact and activation change.

**Requirements:** R1-R3, R5, R7, KTD1-KTD2

**Dependencies:** U1

**Files:** `.github/workflows/release-artifact.yml`, `scripts/build-native-release-artifact.sh`, `scripts/build-release-artifact.sh`, `deploy/linux/install-artifact.sh`, `deploy/linux/ensure-runtime-env.mjs`, `deploy/linux/rewrite-commander-env.mjs`, `deploy/linux/rollback.sh`, `tests/deploy/native-artifact.test.mjs`, `tests/deploy/runtime-env.test.mjs`, `tests/deploy/artifact-migration.test.mjs`, `docs/audit/CHE-215-NATIVE-ARTIFACTS.md`

**Approach:** Live head is already `faa7696` on base `e96624f`. Verify the unique #25 diff is intact versus that base. Regenerate CI, the immutable native artifact, and the full latch tuple on `faa7696`. Merge only while that tuple still resolves to the live head. Use the authorized GitHub identity that can merge workflow-file changes without switching the persistent CLI login.

**Execution note:** Treat every post-U1 head change as evidence invalidation. Source-only and native artifact profiles remain distinct. Runtime artifact identity is the post-merge squash SHA or artifact digest, never the latched PR-head OID.

**Patterns to follow:** Content-addressed release layout in `docs/MIGRATION.md`; immutable artifact workflow; atomic config rewrite patterns from `packages/files/src/atomic-write.js`.

**Test scenarios:**

- Native artifact: an exact SHA produces a runnable `commanderd` plus source/tree/toolchain/target and binary digest metadata.
- Reproducibility: two builds of the same source and toolchain produce matching artifact evidence.
- Tampering: wrong outer checksum, manifest checksum, binary digest, tar link, or missing binary fails before staging or activation.
- Platform: unsupported architecture fails explicitly instead of selecting compatibility mode.
- Activation: blank lines and documented non-secret operational keys survive; secret-shaped keys and vendor Desktop Commander env are not copied into the rewritten Commander env file; native path follows the `current` release. Child job env remains allowlist-plus-overlay per `docs/protocol/v1.md`.
- Same-SHA reuse: source/native profile mismatch or a different binary digest fails closed.
- Rollback: returning to native or source-only previous release restores or clears native mode deterministically.
- Exact-head latch: all CI, artifact, and independent review evidence covers live #25 head `faa7696` (or the successor head if restacked again).

**Verification:** PR #25 is merged after U1. The merged release workflow can produce an exact-SHA native artifact; no host-side ad-hoc Cargo build is required.

### U3. Reconcile project truth and stale documentation

**Goal:** Make GitHub, Linear, docs, and issue ownership agree without overstating runtime proof.

**Requirements:** R3-R4, R11-R12, KTD4, KTD6

**Dependencies:** U1, U2 for #24/#25 merged-source wording. CHE-220–224 reconciliation from PR #26 has no U1/U2 dependency and may run immediately.

**Files:** `README.md`, `docs/ROADMAP.md`, `docs/audit/CHE-165-FILES.md`, `docs/audit/CHE-203-NATIVE-PROCESS.md`, `docs/audit/CHE-213-NATIVE-SEARCH.md`, `packages/mcp-compat/README.md`, `packages/jobs/README.md`, `crates/commanderd/src/lib.rs`, `.compound-engineering/artifacts/plans/2026-08-29-001-feat-land-remaining-prs-plan.md`

**Approach:** Record #24/#25 as merged source only. Reconcile CHE-214/215 and CHE-221-224 from merge evidence, but write source-landed Linear state rather than Done until each issue's own acceptance evidence exists. Decide whether PR #32 is refreshed, superseded, or closed. Land PR #33 only if its conventions still match the post-stack repo and it receives its own latch.

**Execution note:** Linear changes are administrative writes and require explicit issue-by-issue evidence. Do not close CHE-196, CHE-199, or CHE-200 from merged PRs.

**Patterns to follow:** `STRATEGY.md` status metrics; `CONCEPTS.md` typed evidence terms; current ownership wording in `docs/ARCHITECTURE.md`.

**Test scenarios:**

- Search wording: docs state native search is authoritative when configured and Node search is compatibility-only.
- Ownership wording: files/snapshots/audit are named under their current first-party owners without claiming native completion.
- Screenshot closure: CHE-220 through CHE-224 each map to a merged PR #26 commit or test before status changes.
- M4 protection: CHE-199/200 remain open and CHE-196 remains incomplete after U1/U2.
- Documentation checks: links, provenance checks, and convergence claims do not point at stale draft heads.

**Verification:** A reader can derive the same status from `main`, open PRs, Linear, and docs. Any mismatch is explicitly labeled as administrative lag.

### U4. Close the genuine M4.1 runtime remainder

**Goal:** Satisfy CHE-197 without turning M4 into an unbounded native rewrite.

**Requirements:** R6-R7, R11, KTD3

**Dependencies:** U1, U2, U3

**Files:** `crates/commanderd/src/main.rs`, `crates/commanderd/src/process.rs`, `crates/commanderd/src/runtime.rs`, `crates/commanderd/src/supervise.rs`, `packages/jobs/src/native-runner.js`, `packages/tasks/src/native-runner.js`, `packages/gateway/src/server.mjs`, `tests/jobs/native-runner.test.mjs`, `tests/jobs/restart.test.mjs`, `tests/tasks/native-lifecycle.test.mjs`, `tests/gateway/streamable-http.test.mjs`

**Approach:** Build a CHE-197 boundary matrix with capability, current owner, required M4 owner, restart/reconciliation semantics, acceptance tests, and remaining gap. Inventory process/search/session/job/task routes against it. Fix native `machine.run` wait-policy or reconciliation gaps that the canary contract exercises. Treat files/snapshots/audit as first-party Node-owned for M4 per R11. Record any native-port remainder as a separate CHE-165 or new issue. Do not assign or implement that remainder inside U4.

**Execution note:** Add characterization coverage before changing restart/reconciliation behavior.

**Patterns to follow:** Native process group supervision in `crates/commanderd/src/process.rs`; configured-native fail-closed behavior in `packages/jobs/src/native-search.js`; typed identity in `docs/protocol/v1.md`.

**Test scenarios:**

- Wait modes: native execution preserves exit, regex, idle, and timeout behavior required by `machine.run`.
- Restart: stale RUNNING jobs/tasks become deterministic terminal lost/failed states after daemon or gateway restart.
- Crash: forced daemon exit or `SIGKILL` leaves no ghost RUNNING record and no orphan process group.
- Reconnect: client restart reuses durable device/session identity and cannot route by PID alone.
- Wrong device/corrupt ledger: startup and execution fail closed while preserving diagnostic evidence.
- Task lifecycle: start/status/cancel and partial failure do not duplicate mutation or leave an in-memory-only success.
- Adapter boundary: configured-native process/search failures never fall back silently; adapter-only file/snapshot behavior remains explicitly first-party Node under CHE-165.
- Child env: native process/job/task spawn uses the protocol child-env allowlist plus explicit overlay, never parent `process.env`; a planted unrelated service secret is absent from the child (`tests/jobs/native-runner.test.mjs`, `docs/protocol/v1.md`).

**Verification:** Every required boundary-matrix row has exact-head tests plus restart/recovery evidence before CHE-197 closes. Any remaining native file/snapshot/audit work has a separate owner and does not hide behind a Done status.

### U5. Build the machine-readable vendor-off canary gate

**Goal:** Make CHE-199 executable and auditable before any vendor service is stopped.

**Requirements:** R3, R7-R8, R14, KTD3-KTD5

**Dependencies:** U4

**Files:** `scripts/canary-parity.mjs`, `docs/canary-parity.schema.json`, `docs/CANARY.md`, `docs/MIGRATION.md`, `docs/CONVERGENCE.md`, `deploy/linux/doctor.sh`, `deploy/linux/remote-doctor.sh`, `deploy/linux/rollback.sh`, `tests/deploy/doctor-health.test.mjs`, `tests/deploy/artifact-migration.test.mjs`, `tests/gateway/streamable-http.test.mjs`, `tests/gateway/machine-task.test.mjs`, `tests/files/engine.test.mjs`, `tests/files/snapshot.test.mjs`

**Approach:** Add a first-party harness `scripts/canary-parity.mjs` and versioned schema `docs/canary-parity.schema.json` that emit the pass/fail artifact without stopping any vendor service. Bind source commit, artifact and native-component digests, host architecture, activated path, protocol/schema version, runtime-config fingerprint, policy/capability fingerprint, device identity, test-manifest version, rollback artifact/config tuple, and each contract action. Fail closed on missing release identity, missing rollback tuple, or vendor-mutating steps. Version a narrow expected-difference policy: timestamps, generated IDs, and ordering may be ignored; env contents, secret-shaped fields, egress destinations, bind addresses, and auth/capability denials must not. Keep optional ingress health separate from Commander health. ChatGPT and local-agent proof use stdio, loopback Streamable HTTP, or an already documented private ingress adapter.

**Patterns to follow:** Existing side-by-side rules in `docs/CANARY.md`; immutable release migration in `docs/MIGRATION.md`; structured result and audit references in `docs/protocol/v1.md`.

**Test scenarios:**

- Discovery: initialize, tools/list, schemas, and explicit `device_id` match the supported client contract.
- Files/search: read, transactional write/edit, snapshot/revert, native search, and allowed-directory denial return bounded structured evidence; file/snapshot/audit acceptance is behavioral and does not imply a native implementation.
- Process/task: PTY/session continuity, wait modes, start/status/cancel, timeout, restart, reconnect, and process-group cleanup produce terminal outcomes.
- Security: missing auth, unknown device, denied capability, unexpected egress, secret inheritance, public daemon bind, and vendor hosted path fail closed.
- Ingress: ChatGPT path and a local agent path reach the same gateway contract via loopback/stdio/private adapter; disabling optional OpenAI ingress leaves Commander healthy. Non-loopback `COMMANDER_HOST` fails closed.
- Release: health and doctor report source SHA, artifact digest, native mode, and rollback target consistently.
- Rollback rehearsal: the pinned previous artifact/config tuple is activated and smoke-tested during side-by-side before any vendor stop.
- Redaction: machine-readable evidence redacts secrets, token-shaped values, overlay env values, and private paths.

**Verification:** The canary harness can produce a machine-readable pass/fail artifact without mutating the vendor service. The exact release and rollback target are pinned.

### U6. Execute the authorized canary and rollback drill

**Goal:** Prove CHE-199 on one non-critical target with vendor stopped, then prove recovery.

**Requirements:** R8, R14, KTD5, Covers F3 / AE5

**Dependencies:** U5 and explicit operational authorization

**Files:** `docs/audit/CHE-199-VENDOR-OFF-CANARY.md`, `docs/CANARY.md`, `docs/MIGRATION.md`

**Approach:** Bind the run to one device, artifact/config/policy tuple, rollback tuple, bounded health window, and explicit abort classes. Run side-by-side parity and the rollback rehearsal first. Only then stop the authorized canary vendor service temporarily, exercise the full first-party contract from ChatGPT and one local agent via stdio/loopback/private adapter, and restart gateway and daemon. Restore the declared final state and repeat smoke. If that declared final state is vendor-on, CHE-200's first ring is the first sustained vendor-off and must reuse the same canary host.

**Execution note:** This unit is Outcome B operational proof, not a feature PR. Stop before its first state mutation when authorization, target identity, release identity, or rollback target is missing. `ce-work` on this plan must stop here without mutating hosts.

**Patterns to follow:** Non-destructive preparation in `docs/CANARY.md`; first-party release rollback in `docs/MIGRATION.md`.

**Test scenarios:**

- Side-by-side baseline succeeds without touching vendor configuration.
- Vendor-off run proves every U5 action and records intentional donor differences.
- Daemon/gateway restart leaves no ghost work and restores client connectivity.
- Rollback restores the previous known-good path and post-rollback smoke succeeds.
- Abort classes include unexpected egress, secret inheritance, public or non-loopback daemon bind, missing auth, unknown device, denied capability, and vendor hosted callback; any of these fail the run, restore the declared final state, and block CHE-200.
- Evidence attachments redact secrets, token-shaped values, overlay env values, and private paths.

**Verification:** CHE-199 has exact release, target, timestamps, per-action results, egress evidence, rollback proof, and a final pass/fail attachment. A failed or partial run is not green.

### U7. Build staged fleet inventory and rollout gates

**Goal:** Implement CHE-200 control-plane evidence without migrating hosts yet.

**Requirements:** R3, R9-R10, KTD4-KTD5

**Dependencies:** U5

**Files:** `deploy/linux/remote-doctor.sh`, `deploy/linux/remote-install.sh`, `deploy/linux/install-artifact.sh`, `docs/CANARY.md`, `docs/MIGRATION.md`, `tests/deploy/remote-install.test.mjs`, `tests/deploy/doctor-health.test.mjs`, `tests/deploy/artifact-migration.test.mjs`

**Approach:** Make the assignment ledger authoritative and content-addressed per cohort: device, intended artifact/config/policy tuple, preflight result, staged, activated, verified or rolled back. Define canary, small-batch, and supported-fleet rings with a declared maximum concurrency, minimum successful sample, soak window, protocol N/N-1 rule or hard incompatibility stop, drift/error thresholds, and abort classes. Activation is idempotent; after controller interruption the ledger determines whether each host resumes at staged, active, verified, or rolled-back state.

**Patterns to follow:** Explicit device identity and replacement-device import mode in `docs/MIGRATION.md`; provider-neutral doctor output from U1.

**Test scenarios:**

- Inventory separates healthy, degraded, unhealthy, drifted, and offline hosts.
- Desired/current SHA and artifact digest mismatches are reported before apply.
- A native-profile assignment with a missing, corrupt, wrong-device, wrong-architecture, or source/native digest-mismatched artifact is an explicit exception and never a compatibility-mode success.
- A failed health, execution, reconnect, or rollback check blocks the next ring.
- An incompatible protocol mix, exceeded concurrency, incomplete soak window, or threshold breach blocks promotion.
- An offline host is an explicit exception, never a success.
- Interrupted rollout resumes from durable ring/host evidence without reapplying successful hosts blindly.
- Every candidate host has a known-good rollback release before promotion.

**Verification:** Rollout planning can answer the intended and observed artifact/config/policy tuple per assigned device, which hosts drift or are offline, the controller-resume state, and why promotion is blocked without changing a host.

### U8. Execute staged fleet convergence and retire vendor dependencies

**Goal:** Complete CHE-200 and CHE-196 through authorized ring promotion.

**Requirements:** R9-R10, R12, KTD5-KTD6, Covers F4 / AE6

**Dependencies:** Successful U6 plus U7 plus explicit fleet authorization

**Files:** `docs/audit/CHE-200-FLEET-RETIREMENT.md`, `docs/CANARY.md`, `docs/MIGRATION.md`, `README.md`, `docs/ROADMAP.md`

**Approach:** Promote the CHE-199-proven release ring by ring. Verify each host before proceeding. Stop or disable vendor runtime only after that host passes the replacement contract and rollback remains available. Close M4 with a final supported-fleet report and explicit exceptions. Vendor fallback is the already-installed local Desktop Commander service/binary on that host; rollback remains the first-party previous release when that tuple exists. Hosted remote, Supabase, telemetry callbacks, and any public daemon bind are forbidden as recovery.

**Execution note:** This is a fleet operation, never an implicit tail of a feature PR or normal `ce-work` run.

**Test scenarios:**

- Canary ring reproduces CHE-199 evidence on the promoted artifact.
- Small batch remains healthy through restart/reconnect and rollback checks.
- A failed host blocks the next ring and retains or restores its local vendor unit, never hosted remote.
- Supported-fleet report lists exact release/digest and explicit offline/unsupported exceptions.
- Final vendor retirement removes only dependencies proven unused by all supported clients.

**Verification:** CHE-200 and CHE-196 close from machine-readable fleet and retirement evidence, not from merged code or issue automation.

### U9. Unpark stub after M4 (Outcome B)

**Goal:** Keep M5 parked until CHE-196 closes; record only the unpark pointer.

**Requirements:** R12-R13, KTD6

**Dependencies:** U8

**Files:** `docs/ROADMAP.md`

**Approach:** After Outcome B closes CHE-196, assign the next unused ADR number in a follow-up plan. Keep PR #16 and CHE-189–194 parked until then. Do not implement `packages/targets/` or `tests/targets/` in this campaign.

**Patterns to follow:** M4-before-M5 rule in `docs/ROADMAP.md`.

**Test scenarios:**

- Roadmap still states M5 is parked until CHE-196.
- PR #16 remains draft or is superseded, never auto-landed.

**Verification:** This plan does not start target-fabric productization. The follow-up M5 plan owns CHE-189–194.

---

## Verification Contract

| Gate                                | Applies to                             | Required outcome                                                                                       |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `npm test`                          | U2-U5, U7 when Node surfaces change    | Full Node suite and convergence pass on the exact implementation head.                                 |
| `npm run lint`                      | U2-U5, U7                              | Syntax and repository lint pass.                                                                       |
| `cargo test --workspace --locked`   | U4 and any native-affecting stack head | Approved Rust runner passes the exact head.                                                            |
| Immutable runtime artifact workflow | U2, U5-U8                              | Exact-SHA native artifact builds, reproduces, verifies, and smoke-runs.                                |
| Exact-head latch                    | U1-U3 and every PR                     | Named `merge-gate` SUCCESS and independent APPROVE cover the same live head OID.                       |
| Egress/security matrix              | U4-U8                                  | No unexpected destinations, secret inheritance, public daemon bind, or vendor hosted path.             |
| Canary evidence                     | U6                                     | Machine-readable full contract, restart/reconnect, vendor-off, rollback, and post-rollback smoke pass. |
| Fleet evidence                      | U8                                     | Every ring passes; drift/offline/exceptions and rollback targets are explicit.                         |
| Documentation truth                 | U3, U8-U9                              | README, roadmap, audit docs, GitHub, and Linear use the same typed status boundaries.                  |

---

## Definition of Done

- PR #24 is recorded as merged from latched head `2639591` to squash `e96624f`. PR #25 is merged from an exact-head-latched live head (currently `faa7696` unless restacked again).
- Outcome A: CHE-197 has test-backed process/search/session/job/task closure; CHE-165 accurately owns file/snapshot/audit as first-party Node; canary/fleet harnesses exist without host mutation.
- CHE-214, CHE-215, and CHE-220 through CHE-224 are reconciled to source-landed (not Done) from merged evidence without false runtime claims.
- Outcome B (separate authority): CHE-199 proves the full first-party contract with vendor stopped on one authorized canary and proves rollback; CHE-200 proves staged fleet convergence; CHE-196 closes only from that evidence.
- M5 remains parked until Outcome B. U9 is an unpark stub only.
- Abandoned or superseded implementation attempts are removed from active diffs; historical worktrees are preserved until a separate ownership-led cleanup classifies them.
- No installed vendor service, canary, or fleet host is mutated without the explicit authority required by U6 or U8. `ce-work` on this plan stops before U6/U8 mutation.

---

## Risks & Dependencies

- A squash of #24 changes the base identity for #25 and invalidates all #25 exact-head evidence.
- PR #25 touches `.github/workflows/release-artifact.yml`; the merge identity must have workflow-file authority.
- Closing CHE-197 too early can hide wait-policy, restart, or reconciliation gaps; expanding it to native files/snapshots/audit can delay M4 without issue authority.
- PR #32 can reintroduce stale status if landed without refresh after #24/#25.
- A green canary harness is not a green live canary. U6 is the first vendor-off runtime proof.
- Fleet rollout has external-state and rollback risk. U8 must stop on incomplete host evidence and cannot be inferred from repository success.
- The worktree inventory contains dirty and detached historical lanes. Cleanup without classification risks deleting unpushed user work.

---

## Documentation and Operational Notes

- Keep source SHA, artifact digest, review OID, CI head, canary release, and fleet release as separate fields in evidence.
- Store compact status and stable references in Linear/Brain. Keep full artifacts, logs, snapshots, and rollback material in the repository or ChefShare evidence plane.
- Do not rewrite `docs/CANARY.md` into a claim of execution. Runtime evidence belongs in SHA- and target-scoped audit artifacts.
- After M4, create a separate cleanup ledger for worktrees/branches before any removal.

---

## Sources & Research

- Live authenticated GitHub snapshot via `chef-gh` on 2026-08-30 for PRs #16, #24, #25, #32, #33 and recent merged PRs.
- Linear project `ChefGroep Commander`, milestones and 50 issue records, fetched 2026-08-30.
- `README.md`, `STRATEGY.md`, `CONCEPTS.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/ROADMAP.md`, `docs/CANARY.md`, `docs/MIGRATION.md`, and `docs/UPSTREAM-BASELINE.md`.
- Prior plan `.compound-engineering/artifacts/plans/2026-08-29-001-feat-land-remaining-prs-plan.md`, used as historical comparison only.
- Institutional learnings under `.compound-engineering/artifacts/solutions/`, especially exact-head merge-gate and CE work-engine distinctions.
- Independent Luna research passes for repository patterns, institutional learnings, agent-native parity, and end-to-end flow gaps. Web-agent anonymous verification was non-load-bearing because the repository is private and its runtime lacked local `chef-gh` access.
