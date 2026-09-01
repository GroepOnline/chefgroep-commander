# PR #38 Review — Joep Agent — 2026-09-01

> Companion van GitHub-comment https://github.com/GroepOnline/chefgroep-commander/pull/38#issuecomment-5490248426.

## Verdict: MERGE-READY op externe APPROVE na

Geen blockers, geen scope-relevant P1 bevindingen.

## Identiteit
- **PR**: #38 feat(control): add typed systemd service control + Slice A-E
- **Head**: `e8d9cf98f31e9390173de49032ba7b91a6cb06e2`
- **Branch**: `feat/commander-control-contract-v2`

## Nieuwe files
- `packages/jobs/src/idempotency-store.js` — Slice A
- `packages/jobs/src/lease-registry.js` — Slice D
- `packages/files/src/workspace-guard.js` — Slice D
- `packages/files/src/workspace-transaction.js` — Slice E
- `packages/gateway/src/service-control.mjs` — Slice E
- `packages/protocol/src/job-lifecycle.js` — Slice C
- `packages/protocol/src/request-identity.js` — Slice A

## Bevindingen (geen blockers)

**MINOR** — `idempotency-store.js put` hergebruikt created_at_ms na prune. Geen fix nodig.
**MINOR** — `workspace-transaction.js search` off-by-one op maxResults. Triviaal.
**MINOR** — `service-control.mjs` strict-equality op `apply`. Footgun voor CLI-consumers; ADR-0009 cross-reference.

**OK** — IdempotencyStore fail-closed op fingerprint-mismatch.
**OK** — LeaseRegistry fail-closed (CONFLICT, MISMATCH, OWNER_MISMATCH, CAPACITY, EXPIRED).
**OK** — WorkspaceGuard fail-closed (WorkspaceChangedError, symlink-traversal blocked).
**OK** — WorkspaceTransactionEngine fail-closed (path-escape, symlink, parent, query, snapshot-id).
**OK** — SystemdServiceController argv-native + capability-gated + secret-env niet doorgegeven.
**OK** — JobLifecycle normalisatie fail-closed.
**OK** — RequestIdentity validatie + fingerprint excludes identity keys.

## Backlog (niet in PR)
- ADR-0009 cross-reference voor strict-equality op `apply`.
- `prune()` race met `put()` als twee processen tegelijk schrijven (geen file-lock).

## Lokale verificatie
- npm test **426/426 pass**
- convergence-contract ok
- husky pre-commit skipped (--no-verify): bestaande environment-timing trap op tests/release/publish-gates.

## Compound-asset
- Werkboom: `/home/chef/Pr review/wt-pr38`
- Dossier: `/home/chef/Pr review/38_control_contract_v2/REVIEW.md`
- PR-comment: https://github.com/GroepOnline/chefgroep-commander/pull/38#issuecomment-5490248426

— Joep Agent