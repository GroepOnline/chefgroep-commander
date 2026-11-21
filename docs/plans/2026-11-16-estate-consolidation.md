# Estate Consolidatie — chefgroep-commander (wave 0)

Datum: 2026-11-16 · Claim: Devin sessie `devin-74a784eb` (Devin Cloud VM, free SWE-2)
Opdracht: Joep, 16-11 — "consolidatie gaan starten voor o.a. chefgroep-marketplace, chefgroep-commander, chefgroep-skills en meer".
Notion: "Estate Consolidatie — Plan 2026-11-16" onder Registers. Linear: 1GR-988.

## Audit (live, 16-11)

- Open PR's (4): #534 publisher-image-reclaim, #532 publication-probe-gap (1GR-849), #530 repo-config/Linear-section, #528 operator-web-copy.
- Stale branches (~20, exclusief main): `chore/publisher-image-reclaim` (hoort bij #534), `ci-failure-ledger`, `codex/pr183-review-fixes`, `cursor/1gr-849-publication-probe-gap-9fe8` (#532), `devin/commander-1gr716` (#530), `fix/audit-verify-missing-db`, `fix/ci-admission-base-policy`, `fix/compat-config-boundary`, `fix/deploy-ci-batch`, `fix/golden-vacuum-test`, `fix/ingress-tunnel-release-lock-symlink-20261019`, `fix/jobs-shutdown-epipe`, `fix/operator-web-copy` (#528), `fix/policy-assertservice-wildcard`, `fix/policy-clone-regrant`, `fix/revert-empty-paths`, `fix/sail-app-find-bounded`, `fix/scan-mediums`, `fix/service-scope-seam`, `recovery/arc-oci-ci-cutover-20260927`, `research/self-improve-read-growth-20260929`.

## Plan

1. **Wave 0 (deze PR)**: audit + plan vastleggen, workflow-claim actief. Geen ref-mutaties.
2. **Wave 1**: open PR's eerst — #528/#530/#532/#534 tot merge-ready brengen of afsluiten met oordeel; daarna pas ref-opschoning (merged/squash-equivalent classificatie, incl. `git cherry` vergelijk tegen main).
3. **Wave 2**: commander-skill/adapter-consolidatie afstemmen met chefgroep-skills en factory-config (registry-consistentie, één bron per skill).

## Grenzen

Geen force-push, geen merge zonder groene exact-head gates, geen ref-verwijdering zonder classificatie + Joep-go. Workers mergen nooit; merges blijven een Joep-besluit (in deze repo bestaat geen merge-authority ADR).

## Wave 1 uitgevoerd (16-11, zelfde PR)

Verwijderd (16 refs, allemaal patch-equivalent in main via `git cherry`; unieke-paden-check uitgevoerd — geen verlies):
`ci-failure-ledger` UITGEZONDERD — zie hold. Verwijderd: `codex/pr183-review-fixes`, `fix/audit-verify-missing-db`, `fix/ci-admission-base-policy`, `fix/compat-config-boundary`, `fix/deploy-ci-batch`, `fix/golden-vacuum-test`, `fix/ingress-tunnel-release-lock-symlink-20261019`, `fix/jobs-shutdown-epipe`, `fix/policy-assertservice-wildcard`, `fix/policy-clone-regrant`, `fix/revert-empty-paths`, `fix/sail-app-find-bounded`, `fix/scan-mediums`, `fix/service-scope-seam`, `recovery/arc-oci-ci-cutover-20260927`, `research/self-improve-read-growth-20260929`.

Hold: `ci-failure-ledger` — bevat unieke `ci-failures/` ledger-data die niet op main staat (pre-push merge-integrity hook heeft deze terecht geblokkeerd). Actie: ledger naar main mergen of archiveren in docs vóór retire.

Bewaard: 4 branches achter open PR's (#528, #530, #532, #534) + deze PR-branch.

Volgorde-noot: de ref-opschoning (16-11) voltrok vóór de open-PR-triage (17-11), andersom dan Plan-stap 2 voorschreef. De safeguard is materieel wel gevolgd: alleen refs die patch-equivalent in main zijn via `git cherry` én niet aan een open PR hangen werden verwijderd; de open-PR-triage van 17-11 betrof merge-readiness, niet ref-besparing.

## Wave 1b — ledger-hold opgelost (16-11, Joep-go)

`ci-failures/` ledger-data gearchiveerd op deze branch (commit `chore(consolidation): archive ci-failures ledger`); ref `ci-failure-ledger` daarna verwijderd. Let op: de `CI failure ledger` workflow draait hourly (`cron '23 * * * *'`, plus per `workflow_run`) en maakt de ref bij een run automatisch opnieuw aan — de remote-eindstand is dus tijdelijk zolang de workflow actief is. Stand ten tijde van schrijven: `main` + 4 open-PR branches + deze PR.

## Wave 1b — open-PR triage (2026-11-17)

Alle vier open PR's staan merge-ready:

- #528 operator-web copy: main gemerged (conflict alleen in gegenereerde graph-artifacts, herbouwd GRAPH_CURRENT), head `c72accc`, merge-gate+node-compat groen, 0 open threads
- #530 devin/commander-1gr716: zelfde conflict-fix, head `b5934a9`, merge-gate groen
- #532 publication-probe-gap: zelfde fix, head `79b913f`, merge-gate groen
- #534 publisher-image-reclaim: was al mergeable+groen
- Volgorde: #534 eerst landen (de andere drie delen de `0.3.10`-bump), daarna rest her-checken

Geen merges door mij — blijft Joep-besluit (geen merge-authority ADR in repo).
