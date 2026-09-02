---
title: 'fix: Converge ChefGroep delivery and runtime'
date: 2026-09-01
type: fix
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
module: company-control
tags:
  - commander
  - chefactory
  - brain
  - release
  - pr-convergence
problem_type: integration_issue
---

# fix: Converge ChefGroep delivery and runtime

## Goal Capsule

- **Objective:** Reduce the live Commander and ChefFactory PR graphs to repository-gated landed changes, publish only legitimate product releases, prove native Commander runtime behavior, and restore stable public Brain MCP reachability.
- **Authority:** Live repository state and nested `AGENTS.md` contracts outrank this plan; exact-head CI and independent review outrank historical green evidence; published artifacts outrank checkout builds for canary work.
- **Execution profile:** Autonomous, dependency-ordered, parallel only across isolated repositories or non-overlapping worktrees. Preserve dirty worktrees and user changes.
- **Stop conditions:** Never invent credentials, bypass independent-review identity separation, tag an unversioned product, stop the vendor before canary authority, expose secrets, or mutate UDO state.
- **Tail ownership:** `ce-work` owns implementation, verification, PR landing, release, runtime proof, and verified learning capture.

---

## Product Contract

### Summary

This campaign makes the existing ChefGroep delivery graph converge instead of opening another architecture lane. Commander becomes releasable and demonstrably usable from one immutable native artifact; ChefFactory PRs regain valid CI and land through their own governance; Brain's public MCP route stays stable while canonical writes remain proposal-only.

### Problem Frame

Commander has three open PRs, a release that predates current `main`, incomplete canary/fleet evidence, and vendor lifecycle drift. ChefFactory has thirteen open PRs spanning parse-failed CI, stacked dependencies, competing drafts, conflicts, and OCX runtime supply. Brain is locally healthy but its shared Cloudflare connector was repeatedly restarted by a broken watchdog, causing transient public MCP failures. The CE farm itself contains dangling adapters because the plugin cache disappeared before the owned overlay was published.

### Requirements

- R1. Every PR decision is bound to the live exact head, current required checks, unresolved threads, mergeability, and an independent review from the owning repository's permitted identity.
- R2. Branches are reconciled in dependency order; any head change invalidates older CI and approval evidence.
- R3. Dirty or divergent worktrees are preserved until ownership and supersession are proven; concurrent writers use separate owned worktrees.
- R4. Commander removes hosted or `@latest` vendor MCP dependencies and keeps the installed vendor available until side-by-side canary, rollback, and retirement authority are evidenced.
- R5. Commander releases originate from clean merged `main`, synchronize product versions, publish immutable native artifacts and checksums once, and reuse those exact bytes for canary and stable rollout.
- R6. ChefFactory itself is not tagged because it has no semver contract; ChefApp may be released only through its distinct versioned artifact lane.
- R7. Brain remains proposal-only with promotion and federated reads disabled; public MCP must return the documented unauthenticated challenge without connector restart churn.
- R8. Authenticated Brain smoke never reads, prints, or invents the existing Bearer and leaves Joep's header-paste boundary explicit.
- R9. CE artifacts stay under each repository's configured `.compound-engineering/artifacts`; CE transient state resolves through `ce-runtime`, never OS `/tmp`.
- R10. Verified fixes produce durable evidence and one scoped `ce-compound` learning; unverified hypotheses do not enter the knowledge store.

### Acceptance Examples

- AE1. Given a PR receives a new commit, when landing eligibility is evaluated, then only CI and approval attached to the new commit OID count.
- AE2. Given Commander publishes a candidate, when the laptop canary is installed, then the installed binary digest matches the GitHub release asset and rollback target while the vendor remains recoverable.
- AE3. Given a shared tunnel watchdog fails, when Brain public MCP is probed repeatedly, then the connector remains stable and unsigned `POST /mcp` returns `401` without relaxing edge security.
- AE4. Given a ChefFactory PR inherited the invalid workflow expression, when it is updated onto fixed `main`, then validation jobs instantiate before repository-local merge gates are assessed.

### Scope Boundaries

- No blanket ChefFactory tag or invented release contract.
- No autonomous OAuth, secret retrieval, or ChatGPT header entry.
- No force-push, production-data deletion, UDO-plane work, or broad worktree cleanup.
- No vendor retirement from package tests or build evidence alone.
- Frontend feature expansion and unrelated M5 work remain deferred unless an existing PR requires reconciliation to land safely.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **Graph-first landing.** (session-settled: user-directed — chosen over isolated PR babysitting: the user requested all PRs, worktrees, CI errors, releases, and runtime in one autonomous graph loop.) Model each PR, release, runtime proof, and CE repair as a node with exact prerequisites.
- KTD2. **Repository-local governance.** Commander and ChefFactory retain their own CI names, identity rules, bootstrap, and release semantics; no gate is transplanted by analogy.
- KTD3. **Published-byte canary.** Commander canary and rollback use the same published native artifact, never a dirty checkout or per-host rebuild.
- KTD4. **Root-cause repair.** Apply `principle-fix-root-causes`, `principle-sequence-verifiable-units`, `principle-prove-it-works`, and `principle-never-block-on-the-human`: reproduce, repair the owning layer, verify the real path, then advance.
- KTD5. **No duplicate CE source.** The owned `chefgroep-skills` overlay is the CE source; dangling farm links are not repaired by editing plugin cache or copying vendor trees into product repositories.

### High-Level Technical Design

```mermaid
flowchart TB
  CE[CE setup and implementation plan] --> C47[Commander PR 47]
  CE --> C45[Commander PR 45]
  CE --> C46[Commander PR 46 correction]
  C47 --> CR[Commander merged main release candidate]
  C45 --> CR
  C46 --> CR
  CR --> REL[Immutable native release]
  REL --> CAN[Side-by-side canary and rollback]
  CAN --> FLEET[Staged fleet evidence]
  FM[ChefFactory main CI repair] --> FL[Main-based leaf PRs]
  FM --> GH[GH-AW stacked PRs]
  FL --> FA[ChefFactory convergence]
  GH --> FA
  BE[Brain edge stability] --> AUTH[Joep-only authenticated smoke]
  CE --> CMP[Verified ce-compound learnings]
  CR --> CMP
  FA --> CMP
  BE --> CMP
```

### Assumptions

- Existing authenticated GitHub, fleet, and control-plane tools remain available; their live receipts determine whether a unit can proceed.
- An automated independent reviewer may satisfy a gate only when repository policy proves identity and credential isolation at the exact head.
- Temporary third-party or runner outages are retried only after root-cause classification; green-by-rerun alone is not a fix.

---

## Implementation Units

| Unit | Outcome                                     | Primary surface                          | Depends on             |
| ---- | ------------------------------------------- | ---------------------------------------- | ---------------------- |
| U1   | Restore CE execution health                 | `chefgroep-skills` overlay and farms     | none                   |
| U2   | Land Commander PR #47                       | precommit isolation                      | none                   |
| U3   | Land Commander PR #45                       | control/audit contracts                  | none                   |
| U4   | Correct and land Commander PR #46           | cloud MCP config                         | U2 for safe hooks      |
| U5   | Cut next Commander release                  | versions and release workflow            | U2, U3, U4             |
| U6   | Prove Commander canary                      | release artifact and laptop runtime      | U5                     |
| U7   | Prove Commander fleet rollout               | assignment ledger and cohorts            | U6                     |
| U8   | Restore ChefFactory leaf CI                 | main-based open PR branches              | fixed ChefFactory main |
| U9   | Reconcile ChefFactory overlapping/draft PRs | #452, #459, #430                         | U8 evidence            |
| U10  | Repair GH-AW stack                          | #321, #448, #453                         | fixed ChefFactory main |
| U11  | Land remaining ChefFactory leaves           | #461, #460, #457, #456, #454, #451, #450 | U8, reviews            |
| U12  | Release ChefApp if eligible                 | `apps/chefapp` release lane              | U9, U10, U11           |
| U13  | Stabilize Brain public MCP                  | fleet watchdog and edge                  | none                   |
| U14  | Capture durable learnings and evidence      | CE solutions and operator docs           | verified units         |

### U1. Restore CE execution health

- **Goal:** Publish or relink the owned CE overlay so `ce-setup`, `ce-plan`, `ce-work`, and `ce-compound` resolve without the removed plugin cache.
- **Requirements:** R9, R10.
- **Dependencies:** None.
- **Files:** `chefgroep-skills/skills/ce-*/`, Commander `.compound-engineering/config*.yaml`, ChefFactory `.compound-engineering/config*.yaml`.
- **Approach:** Preserve overlay precedence, validate the owned fork, land its existing PR if gated, then publish and relink farms idempotently. Do not edit cache targets.
- **Test scenarios:** A missing plugin cache resolves to owned real skill directories; repeated relink leaves the same targets; non-symlink owned skills are never overwritten; runtime paths remain under ChefFactory `runtime/`.
- **Verification:** Every named `SKILL.md` and required script is readable from `~/.agents/skills`, and overlay verification passes.

### U2. Land Commander PR #47

- **Goal:** Make Git fixture tests incapable of corrupting shared repository metadata during hooks.
- **Requirements:** R1-R3.
- **Dependencies:** None.
- **Files:** PR #47's declared precommit, supervisor, and fixture-test paths.
- **Approach:** Verify the live head, exact-head CI, independent approval, and Kater latch; merge through repository policy.
- **Test scenarios:** Hook fixture Git environment is isolated; canonical refs and `core.bare` remain unchanged; formatter and persistence coverage pass.
- **Verification:** Exact-head gate and approval match; merged-main checks pass; canonical refs remain intact.

### U3. Land Commander PR #45

- **Goal:** Land adapter-aware control provenance and lifecycle without stale approval credit.
- **Requirements:** R1-R3.
- **Dependencies:** None.
- **Files:** PR #45's gateway, audit, protocol, and test paths.
- **Approach:** Materialize the live PR head in an isolated worktree, review current code, obtain permitted independent approval, then merge and re-prove main.
- **Test scenarios:** Device identity remains explicit; ineligible routes fail closed; audit provenance survives lifecycle transitions; stale reviews do not satisfy the latch.
- **Verification:** Current OID owns both required checks and approval; full repository test contract passes.

### U4. Correct and land Commander PR #46

- **Goal:** Keep repo-managed MCP strictly first-party and land the corrected cloud environment.
- **Requirements:** R1-R4; Covers AE1.
- **Dependencies:** U2 before relying on normal hooks; independent correction and CI may proceed earlier.
- **Files:** `.cursor/mcp.json`, `AGENTS.md`, `docs/CLOUD_AGENT.md`, `tests/ci/cloud-agent-environment.test.mjs`.
- **Approach:** Remove hosted and `@latest` donor servers, latch the exact first-party key set, then rerun exact-head CI and independent review.
- **Test scenarios:** Vendor package, hosted endpoint, and remote token are rejected; loopback Commander remains configured; fixture execution cannot corrupt shared Git state.
- **Verification:** Focused cloud tests, lint, full Node suite, convergence, exact-head CI, approval, and merge receipt are green.

### U5. Cut the next Commander release

- **Goal:** Publish one version-synchronized native release from the fully merged clean head.
- **Requirements:** R1, R2, R5; Covers AE2.
- **Dependencies:** U2, U3, U4.
- **Files:** `package.json`, package manifests, Cargo manifests, `docs/RELEASE.md`, release workflows and version tests.
- **Approach:** Determine the semver increment from shipped behavior, update every governed version surface, validate the clean merged commit, tag that exact commit, and publish native artifact plus checksums once.
- **Test scenarios:** Version drift fails; tag peels to merged main; manifest SHA/target/toolchain match; release assets have verified digests; republishing or mismatched ancestry fails closed.
- **Verification:** GitHub tag and release point to the same peeled commit; downloaded assets verify independently.

### U6. Prove Commander side-by-side canary and rollback

- **Goal:** Demonstrate the released native artifact on the laptop without sacrificing the vendor rollback path.
- **Requirements:** R4, R5; Covers AE2.
- **Dependencies:** U5.
- **Files:** `docs/CANARY.md`, `docs/audit/`, deployment evidence paths.
- **Approach:** Install the published artifact, bind expected SHA and digest, exercise native health, MCP, run/task, persistence, restart, and rollback; preserve vendor processes until the authority gate permits temporary vendor-off proof.
- **Test scenarios:** Native doctor passes; restart retains identity and ledgers; machine operations work; rollback restores reviewed release; vendor-off and restoration are separately evidenced.
- **Verification:** Machine-readable evidence binds host, actor, artifact, config, rollback target, and final state.

### U7. Prove staged Commander fleet rollout

- **Goal:** Roll the proven artifact through authorized cohorts and reconcile vendor retirement.
- **Requirements:** R3-R5.
- **Dependencies:** U6.
- **Files:** Fleet assignment ledger, drift inventory, CHE-200 evidence surfaces.
- **Approach:** Resolve unknown/offline hosts, deploy by content-addressed assignment, verify each cohort, and retain rollback until retirement criteria pass.
- **Test scenarios:** Offline or mismatched hosts fail closed; cohort drift is visible; partial rollout rolls back deterministically; no old checkout becomes authority.
- **Verification:** Every target has artifact/version/health evidence or an explicit unresolved classification.

### U8. Restore ChefFactory main-based PR validation

- **Goal:** Rebase or merge fixed `main` into leaves whose workflows failed before job creation.
- **Requirements:** R1-R3; Covers AE4.
- **Dependencies:** ChefFactory `main` workflow repair green.
- **Files:** Each PR's changed paths plus `.github/workflows/validate.yml` inherited from main.
- **Approach:** Process #461, #460, #459, #457, #456, #454, #451, and #450 in isolated existing or new worktrees; one head update and exact-head run at a time.
- **Test scenarios:** Workflow parses; jobs instantiate; schema catalog stays compatible; each leaf's focused tests pass.
- **Verification:** Every leaf has a fresh head, real job graph, and repository-local merge-gate evidence.

### U9. Reconcile overlapping and conflicted ChefFactory drafts

- **Goal:** Resolve #452 versus #459 and classify #430 without discarding unique work.
- **Requirements:** R1-R3.
- **Dependencies:** U8 comparison evidence.
- **Files:** PR diff sets and their schema/catalog contracts.
- **Approach:** Compare semantics and provenance, migrate unique value to the authoritative branch, close only proven superseded work, and repair #430 only if its campaign artifact remains load-bearing.
- **Test scenarios:** No requirement disappears; duplicate implementations are not both landed; conflicted schema changes validate against current main.
- **Verification:** Each draft ends merged, superseded with trace, or explicitly blocked with preserved worktree evidence.

### U10. Repair the ChefFactory GH-AW stack

- **Goal:** Reconcile #321, #448, and #453 while proving OCX supply rather than mistaking proxy 503s for documentation defects.
- **Requirements:** R1-R3.
- **Dependencies:** Fixed ChefFactory main.
- **Files:** GH-AW workflow, schema catalog, provenance, docs-drift agent, and api-proxy surfaces.
- **Approach:** Repair #321 first, rebase children in stack order, prove the proxy path independently, then refresh exact-head approval when any head changes.
- **Test scenarios:** Schema catalog accepts the stack; docs-drift output exists; model metadata resolves; Squid/API proxy returns a valid Responses stream; timeouts surface as supply failures.
- **Verification:** Parent and child heads are conflict-free, job-complete, independently reviewed, and landed in dependency order.

### U11. Land remaining ChefFactory leaves

- **Goal:** Clear approved, green leaf PRs without cross-contaminating dirty worktrees.
- **Requirements:** R1-R3.
- **Dependencies:** U8 and valid independent reviews.
- **Files:** Each PR's declared diff only.
- **Approach:** Review and land smallest independent leaves first; after every merge, refresh branches whose base changed and invalidate stale evidence.
- **Test scenarios:** Exact-head gates cover actual diffs; nested AGENTS contracts are followed; main remains deployable after each merge.
- **Verification:** Open PR inventory contains only explicit blockers or zero PRs; main CI is green.

### U12. Release ChefApp if eligible

- **Goal:** Use ChefApp's own artifact/version contract without tagging ChefFactory itself.
- **Requirements:** R6.
- **Dependencies:** U9-U11 and a proven ChefApp release candidate.
- **Files:** `apps/chefapp/` version, release workflow, installer, and artifact provenance surfaces.
- **Approach:** Determine whether `4.0.0-dev` has a complete release contract; if not, leave a precise blocker rather than inventing a tag.
- **Test scenarios:** Release artifact binds reviewed source and platform; installer verifies it; repository root remains unversioned.
- **Verification:** A legitimate ChefApp release exists with exact artifacts, or the release is explicitly blocked by its missing contract.

### U13. Stabilize Brain public MCP

- **Goal:** Keep the existing public MCP edge continuously reachable without widening routes or weakening security.
- **Requirements:** R7, R8; Covers AE3.
- **Dependencies:** None.
- **Files:** Fleet watchdog unit/script and Brain runbook/evidence surfaces; no Brain data files.
- **Approach:** Trace connector restarts to their owner, disable only the destructive invalid probe, preserve tunnel config and local services, and verify the actual public `POST /mcp` contract.
- **Test scenarios:** Connector remains running beyond watchdog intervals; unsigned public MCP returns `401` repeatedly; local health is `204`; proposal-only and promotion flags remain unchanged.
- **Verification:** Before/after service and Docker-event evidence proves restart churn stopped; authenticated smoke remains Joep-only.

### U14. Capture durable learnings and final evidence

- **Goal:** Make solved root causes cheaper to avoid and keep release/runtime claims reproducible.
- **Requirements:** R10.
- **Dependencies:** Each source unit must be verified first.
- **Files:** `.compound-engineering/artifacts/solutions/`, `CONCEPTS.md` when vocabulary qualifies, and existing operator evidence docs.
- **Approach:** Run one non-interactive `ce-compound` per non-trivial verified root cause, deduplicate existing solutions, validate claims, and update stale status text in place.
- **Test scenarios:** Claims resolve to current files/PRs/receipts; unmerged changes are labeled pending; secrets and raw logs are absent.
- **Verification:** Solution frontmatter and mechanical claim validation pass; final inventory matches GitHub, tags/releases, worktrees, CI, and live runtime.

---

## Verification Contract

| Surface              | Required proof                                                                            | Applies to  |
| -------------------- | ----------------------------------------------------------------------------------------- | ----------- |
| Commander Node       | Focused suite, `npm run lint`, isolated full `npm test`, convergence                      | U2-U5       |
| Commander Rust       | `cargo test --workspace --locked` on approved runner and native artifact receipts         | U5-U7       |
| Commander governance | Named exact-head gate, independent approval on same OID, Kater latch                      | U2-U5       |
| ChefFactory          | `scripts/ci-local.sh` or affected graph plus live exact-head GitHub checks and merge gate | U8-U12      |
| Release              | Peeled tag commit, manifest, checksums, asset digests, ancestry and version sync          | U5, U12     |
| Runtime              | Direct service health, MCP handshake, execution, persistence, restart and rollback        | U6, U7, U13 |
| CE                   | Overlay verifier, readable farm targets, parser-safe plan/solution artifacts              | U1, U14     |

---

## Definition of Done

- Every open PR is merged, deliberately superseded with preserved trace, or blocked by an exact external condition; no stale CI or approval is counted.
- Commander has a clean merged release head, verified native assets, successful side-by-side canary and rollback evidence, and an explicit staged fleet/retirement outcome.
- ChefFactory remains untagged unless its architecture adopts semver; ChefApp is released only through its own proven contract.
- Brain public MCP is stable and returns the documented challenge; proposal-only safety remains intact; the only remaining authenticated step is explicitly Joep-owned.
- CE skill resolution no longer depends on a vanished plugin cache, and verified learnings are captured without duplicating vendor trees.
- Canonical checkouts contain no abandoned experiment code, accidental ref corruption, hidden service mutation, or unexplained worktree cleanup.
