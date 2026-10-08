# Commander consolidation ledger — 2026-09-30

Baseline at start: `origin/main@c3964e170b965c9ece332118affbd906b301313c`
(12 commits, 215 files after v0.2.4 `ac2d6247`), 10 open PRs, 39 non-main
remote branches. Goal: one authoritative main, no valuable unique work lost,
no obsolete lanes reintroduced, trusted publishing isolated, release from an
exact head.

Method: live latch (repo/remote/HEAD/PR heads re-resolved before every
mutation, `CHEFGROEP_PR_LATCH` carried on rebase/force-push), per-PR unique
semantic delta against current main (not commit counts), repo-owned census
tooling (`scripts/classify-unique-refs.mjs --base=origin/main`), focused plus
full local suites, and exact-head GitHub CI (merge-gate SUCCESS + review)
before every landing.

## Landing PRs

| PR | Branch | Head | Supersedes | Content |
|---|---|---|---|---|
| #152 | fix/security-correctness-consolidation | `1fc4716` → merged `52125cd` | #150 #146 #135 #147 #145 | symlink/TOCTOU job-state path canonicalization; exited-job cancel safety; isolated verify helper; local_action arbitrary-execution removal behind fail-closed ChefGroep Auth; bounded-read growth hardening; CodeFactor cleanups |
| #153 | ci/oci-release-trust-consolidation | `6bc8762` → rebased `6851052` | #148 #144 | all artifact builds on the OCI pool (Zig backend); tag-gated publish only on `commander-release-publisher`; secretless publisher admission smoke; graph-refresh + release readiness off retired Azure labels; pinned per-job gh CLI; Azure Spot runner retirement |
| #154 | fix/operator-web-logout | `de2e587` → rebased `5b3abd2` | #139 | same-origin operator logout (Referrer-Policy) with strict CSRF/origin checks; real-Chromium lifecycle tests |
| #155 | docs/agent-operating-model | `7219856` → rebased `bb50875` | #151 #138 | execution latches in AGENTS.md; runner trust audit retained as labeled history with current OCI status header |

## Starting PR dispositions

| PR | Disposition | Proof |
|---|---|---|
| #135 | Landed via #152 (unique delta); branch unsafe-by-history (old executor) not merged | #152 diff; audit doc `docs/audit/2026-09-27-pr135-security-recovery.md` |
| #138 | Landed via #155 with stale claims relabeled historical | #155 diff header |
| #139 | Landed via #154; real-browser verification rerun on the reconstruction head | #154; Chromium 151 both viewports pass |
| #144 | Superseded by #153 (trust separation kept; unprovable `release-publisher` label replaced by the proven `artifact-builder` admission contract) | run 36646255017 log; repo runners API |
| #145 | Landed via #152 | #152 diff |
| #146 | Landed via #152 (Class-A behavior only; historical tree state not merged) | #152 diff |
| #147 | Landed via #152 (search-core + test only; CI variants already on main via #143) | two-dot diff vs main |
| #148 | Landed via #153 (retirement reconstructed on main; publisher scripts retained) | #153 diff |
| #150 | Landed via #152 | #152 diff |
| #151 | Landed via #155 | #155 diff |

## Branch dispositions (all 39 non-main branches)

Landed/superseded by the landing PRs above:
`chore/agent-session-guardrails-20260930`, `cursor/consolidate-closed-prs-6fc0`,
`docs/recovery-runner-trust`, `fix/codefactor-maintainability-issues`,
`fix/recovery-operator-regressions`, `fix/recovery-verification-isolation`,
`fix/recovery-verification-isolation-main-20260929`,
`recovery/azure-publisher-smoke-20260927`,
`research/jobs-state-symlink-isolation-20260930`,
`research/self-improve-read-growth-20260929`,
`research/self-improve-read-growth-main-20260930` (identical to base; empty),
`wip/retire-legacy-azure-spot-after-143-20260930`.

Contained in main already (squash-merged earlier; two-dot diff would only
delete main-owned lines — census class B):
`add-release-workflow`, `code-coverage-agent/setup-code-coverage-reporting`
(no product change), `docs/canary-transport-hardening-notes`,
`docs/deepwiki-forensics-20260919`, `docs/screenshot-plan-r7-clarity`,
`feat/arm-canary-preflight-20260924`, `feat/commander-connect-web-20260924`
(operator surface superseded by #129), `feat/mcp-fleet-client-auth` (fleet
bind auth landed; evolved on main), `feat/update-awareness` (update-check/
timer/doctor files exist on main in evolved form), `fix/capgraph-optional-20260911`,
`fix/ci-node-job-timeouts-20260924`, `fix/commander-otel-core-ghsa-20260924`,
`fix/commander-release-identity-and-rollback` (publish gates + monotonic +
rollback on main), `fix/commander-runner-images-20260923` (azure runner era),
`fix/daytona-computer-use-readiness` (daytona readiness on main),
`ops/commander-recovery-20260922` (docs, historical).

Unsafe to merge wholesale (never land; safe subset already on main):
`cursor/mcp-cloudflare-worker-c914`, `droid/commander-cloudflare-131` —
contain the pre-#135 arbitrary `local_action` executor behind OAuth;
importing them would reintroduce the removed command-execution path.

Obsolete/superseded architecture: `ops/hosted-runner-capacity-probe-20260927`
(GitHub-hosted capacity probe; OCI pool is the chosen lane), and
`droid/commander-component-web` (component operator surface superseded by
main #129; deliberately not restored per the #139 recovery audit).

Forensic archives (census class C — preserve, never prune/land):
`recovery/20260911/async-execution-scheduler-6844bbca`,
`recovery/20260911/chefgroep-commander-76971525`,
`recovery/20260911/execution-workspace-adapter-74bf5a88`,
`recovery/20260911/gro2-1727-pr-artifact-trust-e295c847`,
`recovery/20260911/issue-56-execution-budget-9c407cf7`,
`recovery/20260911/pr71-autopilot-1788736965-8bc96d39`,
`recovery/workload-redaction-20260919` (redaction on main in evolved form).

Census evidence: `node scripts/classify-unique-refs.mjs --base=origin/main`
(42 refs live at run time; classification invariants enforced by
`tests/provenance/unique-ref-*.test.mjs`).

## Security-relevant outcomes

- The arbitrary OAuth-gated local execution path (#135 family) is disabled at
  the source with test-enforced absence of exec/network imports; the two
  branches that still carry the old executor are marked never-land.
- Job-state paths reject symlink-hidden banned locations and the
  validate/mkdir swap; cancellation can no longer signal a reused pgid.
- Bounded search reads fail closed on growth.
- Publishing is tag-gated and isolated on the trusted publisher runner group;
  ephemeral OCI runners never hold release credentials; secretless admission
  smokes exist for both lanes.
- Strict CSRF/origin validation retained; same-origin logout restored.

## Release

Next release from this convergence: **0.3.0** (no 0.2.5 tag exists; the
drafted 0.2.5 changelog section is folded into 0.3.0). Rollback target:
v0.2.4.
