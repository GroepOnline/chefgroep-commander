# Improvement plan

This is a prioritized engineering assessment derived from the repository snapshot. It is not a claim that the items are accepted or complete.

## Priority 0 — correctness and release confidence

### 1. Verify installed self-contained artifacts

**Status 2026-11-09:** published releases run through `v0.3.8` with schema-v2 multi-architecture artifacts, twice-built digest comparison and attested provenance. Installed-artifact validation, live canary and rollback remain separate acceptance; source packaging is implemented.

**Acceptance evidence:** install into a clean host/sandbox with no source checkout; offline startup where supported; dependency inventory; checksum/provenance; rollback to the previous immutable artifact.

### 2. Remove stale “current truth” duplication

**Status 2026-11-09:** this consolidation merged `wiki/` and `droid-wiki/` into `docs/wiki/` and refreshed the mutable claims; snapshot pages stay explicitly dated. Remaining: keep architecture pages timeless and CI-check generated snapshots.

**Acceptance evidence:** one update path; CI detects stale generated snapshot; no page implies deployment from source state.

### 3. Make live-process durability semantics explicit

The protocol says live jobs die with the supervisor while higher-level prose uses durable job/session language. Define which metadata/effects survive restart and how clients reconcile `unknown`, `lost`, `applied` and `verified` states.

**Acceptance evidence:** restart matrix, persisted schema, recovery tests, operator runbook and protocol wording aligned.

## Priority 1 — architecture hygiene

### 4. Generate and verify the code graph

**Status 2026-11-09: done.** `scripts/generate-agent-graph.mjs` regenerates `wiki/Agent-Graph.md`, `wiki/Code-Graph.md` and `docs/graph/agent-graph.{json,dot,html}` from tracked source; CI `--check` detects drift and `graph-refresh.yml` opens review PRs. Original acceptance below is met.

**Acceptance evidence:** deterministic generator; cycles and forbidden edges reported; graph updated by CI.

### 5. Replace cross-package source-path imports with package contracts

Many packages import `../../<package>/src/...` directly. This exposes internal layout and weakens ownership boundaries. Define package exports or workspace package metadata and constrain imports to public entry points.

**Acceptance evidence:** lint rule; no cross-package deep imports except documented exceptions; contract tests.

### 6. Resolve ADR numbering collision

**Status 2026-11-09: still open.** `docs/adr/` still contains two ADR-0009 files (control-contract-v2 and sandbox-provider-target-fabric). Assign unique immutable identifiers and update references without rewriting decision history.

**Acceptance evidence:** ADR index with unique IDs, status, supersession links and owning subsystem.

### 7. Clarify JS/Rust convergence

Protocol and runtime semantics exist in both JS and Rust shapes. Define generated schemas/conformance vectors so implementations cannot drift.

**Acceptance evidence:** shared golden vectors, cross-language round trips, version negotiation and CI parity matrix.

## Priority 2 — security and operations

### 8. Advance device channel identity

Move from shared bearer-style routing toward per-device keypairs or mTLS-equivalent authenticated channels, including enrollment, rotation, revocation and break-glass recovery.

### 9. Prove OS isolation profiles

Convert cgroup/namespace/seccomp/Landlock roadmap items into explicit execution classes with measurable guarantees and negative tests.

### 10. Unify evidence freshness and exact-head latching

Create one evidence envelope joining source SHA, workflow, review, artifact, activated release, target, runtime observation and expiry. Reject mismatched or stale joins.

### 11. Automate fleet convergence without synthetic health

Provide a read-only view of expected versus activated release, adapter/daemon health and evidence age. Do not collapse dimensions into one green status.

## Priority 3 — productization

### 12. Externalize organization-specific policy

Repository owner allowlists and workload-grant issuance should be injected deployment policy, not universal `GroepOnline` or ChefFactory assumptions.

### 13. Define provider conformance

Create a provider test kit for prepare, bootstrap, credential rejection, partial cleanup, TTL, evidence and destruction semantics before adding more providers.

### 14. Formalize extension contracts

Specify event/evidence/orchestration interfaces for ChefFactory, Brain, ChefShare, Kater and Herdr so core packages remain independently bootable and testable.

## Suggested sequence

```mermaid
flowchart LR
  P0[Release integrity and truth cleanup] --> P1[Package and protocol boundaries]
  P1 --> P2[Channel identity, isolation and evidence]
  P2 --> P3[Provider and extension productization]
```

Each lane should ship as a small PR with exact-head tests, security/egress assessment, remaining risks and no runtime migration from the feature branch.
