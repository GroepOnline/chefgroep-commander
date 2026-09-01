---
title: Establish engineering workflow conventions - Plan
type: feat
date: 2026-08-30
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# Establish engineering workflow conventions - Plan

## Goal Capsule

- **Objective:** Make Commander repository workflow conventions explicit for issue tracking, domain-context discovery, and agent startup without changing product/runtime behavior.
- **Authority:** `AGENTS.md`, repository remotes, current GitHub labels, the existing monorepo layout under `packages/`, and the `setup-engineering-workflows` contract.
- **Stop if:** implementation would overwrite existing labels, create a second canonical agent instruction file, or invent domain contexts that are not yet modeled.
- **Tail:** a future repo-local `triage` skill may add `docs/agents/triage-labels.md` and canonical-role label mappings when that capability actually exists.

---

## Product Contract

### Summary

Commander needs durable repository-local workflow guidance so agents can identify the tracker, discover domain documentation correctly in a monorepo, and enter the repository through one canonical instruction file.

### Problem Frame

The repository already has GitHub remotes, a canonical `AGENTS.md`, system ADRs, and multiple packages, but it has no `docs/agents/` workflow contract. Agents therefore have to infer tracker and context conventions repeatedly. The repository also has no repo-local `triage` skill, so creating triage-role configuration now would establish a convention with no active consumer.

### Requirements

- R1. Document GitHub Issues as the repository issue tracker and use `gh` from the repository clone as the normal interface.
- R2. Preserve existing GitHub labels; do not overwrite or rename them as part of setup.
- R3. Record the repository as multi-context-capable because `packages/` contains multiple first-party components, while keeping context files lazy: read `CONTEXT-MAP.md` / context `CONTEXT.md` files when present and proceed silently when absent.
- R4. Keep `AGENTS.md` as the single canonical agent instruction file; do not create `CLAUDE.md`.
- R5. Add concise pointers in `AGENTS.md` to the durable issue-tracker and domain-doc conventions.
- R6. Do not create `docs/agents/triage-labels.md` or new canonical triage labels until a repo-local `triage` skill exists.
- R7. No runtime, fleet, service, dependency, SQL, or product behavior changes are part of this lane.

### Acceptance Examples

- AE1. A new agent entering the repo can read `AGENTS.md` and immediately find the issue-tracker and domain-doc contracts.
- AE2. An agent working on one package consults system ADRs plus a relevant context document when one exists, without treating missing context files as an error.
- AE3. The repository's current GitHub labels remain unchanged after this work.

### Scope Boundaries

**In scope:** `docs/agents/issue-tracker.md`, `docs/agents/domain.md`, and a minimal `AGENTS.md` pointer block.

**Deferred to Follow-Up Work:** repo-local triage capability, triage label-role mapping, and actual bounded-context glossary creation through domain-modeling work when domain terms are resolved.

**Out of scope:** runtime code, CI behavior, fleet configuration, service mutation, package dependencies, new issue labels, and a second agent instruction file.

---

## Planning Contract

### Assumptions

- GitHub is authoritative for repository issues because `origin` points to `GroepOnline/chefgroep-commander` and authenticated `gh label list` succeeds in this checkout.
- The `packages/` directory is sufficient monorepo evidence to document multi-context discovery rules, but not sufficient evidence to invent concrete bounded-context files.
- No repo-local `triage/SKILL.md` exists in the tracked tree, so triage configuration is intentionally deferred.

### Key Technical Decisions

- KTD1. Use GitHub Issues as the documented tracker, chosen over local Markdown tracking because the repository already has a reachable GitHub remote and authenticated issue/label tooling. Governs R1-R2.
- KTD2. Document multi-context discovery semantics without creating `CONTEXT-MAP.md` or package `CONTEXT.md` files yet, chosen over pre-populating speculative domain models because context artifacts should be created only when domain knowledge is actually resolved. Governs R3.
- KTD3. Extend the existing `AGENTS.md` in place, chosen over adding `CLAUDE.md` because one canonical instruction surface avoids drift. Governs R4-R5.
- KTD4. Defer triage-role configuration until a repo-local triage consumer exists, chosen over creating unused canonical labels or mapping files. Governs R2, R6.

### System-Wide Impact

This changes agent onboarding and repository navigation only. It does not change Commander execution, security boundaries, network behavior, package APIs, CI, or deployment state.

---

## Implementation Units

### U1. Document GitHub issue-tracker conventions

**Goal:** Make the issue-tracking SSOT and safe label posture explicit.

**Requirements:** R1, R2, R6

**Dependencies:** none

**Files:** `docs/agents/issue-tracker.md`

**Approach:** Capture GitHub Issues as the tracker, normal `gh` operations, repository inference from the remote, and the rule that existing labels are preserved. State that triage-role mappings are absent by design until a repo-local triage skill exists.

**Patterns to follow:** current `origin` remote; current GitHub label inventory; repository `AGENTS.md` autonomy and branch/PR rules.

**Test expectation:** none -- documentation-only workflow contract.

**Verification:** The document names the correct repository/tracker, contains no secrets, and does not claim that canonical triage labels currently exist.

### U2. Document monorepo domain-context discovery

**Goal:** Give agents a stable way to discover domain docs and ADRs across Commander packages.

**Requirements:** R3, R7

**Dependencies:** none

**Files:** `docs/agents/domain.md`

**Approach:** Document `CONTEXT-MAP.md` / per-context `CONTEXT.md` discovery as a lazy convention for the multi-package repository, preserve `docs/adr/` as the system-wide decision source, and require agents to proceed silently when context files do not yet exist.

**Patterns to follow:** `packages/` workspace layout and existing `docs/adr/` system decisions.

**Test expectation:** none -- documentation-only workflow contract.

**Verification:** The document does not invent package ownership or domain terms and clearly distinguishes system ADRs from future context-local documentation.

### U3. Wire workflow pointers into the canonical agent instructions

**Goal:** Make the new contracts discoverable at agent startup without duplicating instruction surfaces.

**Requirements:** R4, R5, R7

**Dependencies:** U1, U2

**Files:** `AGENTS.md`

**Approach:** Add a compact `## Agent skills` section with pointers to the issue-tracker and domain-doc contracts. Preserve all existing Commander mission, security, validation, quality, PR, and Compound Engineering instructions unchanged.

**Patterns to follow:** existing concise section style in `AGENTS.md`.

**Test expectation:** none -- documentation-only instruction wiring.

**Verification:** `AGENTS.md` remains the only canonical root agent instruction file and every referenced path exists.

---

## Verification Contract

- Inspect `git diff --check` for whitespace/errors.
- Verify `AGENTS.md`, `docs/agents/issue-tracker.md`, and `docs/agents/domain.md` are the only product-workflow files changed beyond the CE plan artifact.
- Verify no `CLAUDE.md`, `docs/agents/triage-labels.md`, `CONTEXT-MAP.md`, or package `CONTEXT.md` was introduced.
- Re-run `gh label list` read-only and confirm no label mutation was performed by this lane.
- Security/egress assessment: documentation-only; no new external calls, telemetry, secrets, runtime egress, or service exposure.

---

## Definition of Done

- The two durable workflow docs exist and agree with current repository state.
- `AGENTS.md` points to both without duplicating their contents.
- Existing GitHub labels are untouched and triage setup remains deferred.
- The branch contains no unrelated changes and passes diff/whitespace verification.
