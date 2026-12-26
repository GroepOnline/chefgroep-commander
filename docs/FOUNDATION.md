# Foundation reconciliation

This record reconciles source work on 2026-09-11 against
`main@54c9d9f2ea5e8712b870408b8634ba9b240c74f9`.
It covers the existing branches, closed-unmerged PRs and fourteen linked worktrees
present at the start of the campaign. It does not authorize or prove fleet
migration. GitHub Issues remain the live acceptance tracker. PRs #81 and #82 subsequently
landed the recovered verifier filtering, wiki, checkout recovery and CodeQL Node
setup. The optional app source contract is described in [ChatGPT app](CHATGPT-APP.md);
its real ChatGPT acceptance remains open.

## Source acceptance

| Foundation                                 | Source and evidence                                                                                 | Disposition                                                                         |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Donor baseline and no vendor callbacks     | PRs #1–#2; `tests/golden`, `tests/egress`, `tests/provenance`                                       | Landed; preserve MIT provenance                                                     |
| Protocol, identity, audit                  | PRs #4, #38, #40, #45, #72; `tests/protocol`, `tests/audit`                                         | Landed                                                                              |
| Native process/task/search ownership       | PRs #19, #23, #77; `tests/jobs`, `tests/tasks`, Rust workspace                                      | Landed; native CI required                                                          |
| Request-scoped budgets                     | PR #58; `Policy.lease()`, `tests/policy/budgets.test.mjs`                                           | Landed; deterministic delayed-wait regression repaired in #80                       |
| Async execution and causal recovery        | PRs #65–#66; `tests/execution`                                                                      | Landed; recover verifier evidence filtering from `9a1ba21`                          |
| Workspace patch and guarded rollback       | PR #73; `tests/execution/workspace-adapter.test.mjs`, `tests/files/guarded-revert.test.mjs`         | Landed; preserve concurrent-write and displaced-inode protection                    |
| Trusted screen capture                     | PRs #17, #26; `packages/screen`, gateway tests                                                      | Landed; portal denial never authorizes X11 fallback                                 |
| Standalone targets and governed Daytona    | PRs #16, #41, #63, #75; `tests/targets`                                                             | Landed; provisioned compute remains distinct from explicit devices                  |
| Private routing and optional ingress       | PRs #11–#12, #22, #74; gateway/ingress tests                                                        | Landed; ingress is optional and daemon stays private                                |
| Reproducible, self-contained release       | PRs #68–#71, #78–#79; deploy/release tests                                                          | Landed; GitHub publishes v0.2.2; installation is separate evidence                  |
| First-party canary collector               | PRs #53, #59–#60; collector/stdio tests                                                             | Source and real installed-agent proof complete; see the dated canary evidence below |
| GitHub wiki and CI checkout recovery       | PR #80                                                                                              | Reviewed in this campaign; merge state belongs to GitHub                            |
| CodeQL on declared self-hosted capacity    | PR #76                                                                                              | Reviewed in this campaign; new-head CI required after base update                   |
| Remote screenshot hop authentication       | PR #90 (CHE-222); `packages/gateway/src/server.mjs`, `tests/gateway/screenshot.test.mjs`            | Landed                                                                              |
| Native content-addressed snapshots         | PR #94 (CHE-165); `crates/commanderd/src/snapshot.rs`, `tests/files/search-remainder.test.mjs`      | Landed                                                                              |
| Verified fleet inventory & digests         | PR #100 (CHE-200); `scripts/fleet-inventory.mjs`, `tests/deploy/fleet-inventory.test.mjs`           | Landed                                                                              |
| Privacy-safe gateway telemetry             | PR #105 (CHE-248); `packages/gateway/src/observability.mjs`, `tests/gateway/observability.test.mjs` | Landed                                                                              |
| Authenticated alpha ops evidence           | PR #104; `docs/ALPHA-DELIVERY.md`, `docs/audit/2026-09-15-authenticated-alpha`                      | Landed                                                                              |
| Code quality optimizations                 | PR #106; `packages/jobs/src/supervisor.js`, `packages/ingress-openai-tunnel/src/cli.mjs`            | Landed                                                                              |
| Workload identity & quota envelopes        | PR #93 (CHE-191); `packages/policy/src/workload.js`, `tests/policy/workload.test.mjs`               | Landed; unparked and reconciled                                                     |
| Placement resolver with exclusive leases   | PR #92 (CHE-192); `packages/targets/src/placement.js`, `tests/targets/placement.test.mjs`           | Landed; unparked and reconciled                                                     |
| ChefShare evidence refs & Brain statements | PR #91 (CHE-193); `packages/evidence/src/index.js`, `tests/evidence/evidence.test.mjs`              | Landed; unparked and reconciled                                                     |

## Branch and worktree reconciliation

Squash merges mean an ahead count is not evidence of missing behavior. Compare
changes and tests, not ancestry alone. Re-run the unique-diff classifier
`scripts/classify-unique-refs.mjs` against named `origin/main`. Class A is
two-dot unique-diff uniqueness (see CONCEPTS.md): the two-dot diff on paths
changed since merge-base still adds behavior `main` does not implement.
Three-dot leftover patches and ahead-count are not uniqueness. Class B is a
FOUNDATION landed/superseded leftover or a merged PR (#81, #83, #88) even when
three-dot stats remain, including diffs that would only delete later
`main`-owned lines. `recovery/*` is class C by name before any diff. The
historical worktrees and recovery branches remain intact; their locks are
preservation instructions.

| Existing work                                                                                                | Reconciliation                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feat/async-execution-runtime`                                                                               | #65 owns the runtime. Scheduler changes are in #66.                                                                                                                                                                                                         |
| `feat/async-execution-scheduler`; `recovery/20260911/async-execution-scheduler-6844bbca`                     | #66 owns scheduling. Commit `9a1ba21` contains missing verifier filtering and two regressions recovered here. Do not take its older runtime file: it omits rollback failure evidence added by #73. The archive commit changes generated egress output only. |
| `feat/execution-workspace-adapter`; matching recovery branch                                                 | #73 supersedes this implementation with guarded rollback. Dirty local changes remove `expected_hash` checks and empty the transaction test file; retain them as historical work, never overlay them on main.                                                |
| `fix/canary-mcp-transport-hardening`; `fix/57-canary-clients`                                                | #59 and the first-party loopback client own redirect rejection, bounded response-body reads, stdio failures and release-bound launcher provenance. The older collector would regress v3 evidence and child-env isolation.                                   |
| `fix/issue-56-execution-budget`; matching recovery branch                                                    | Old `forExecution()` patch is superseded by #58 `Policy.lease()` with shared rate limiter and request-scoped budgets.                                                                                                                                       |
| `fix/gro2-1727-pr-artifact-trust`; matching recovery branch                                                  | #69 owns isolated PR versus trusted artifact-builder routing. Old combined runner labels and Docker settings must not replace that contract.                                                                                                                |
| `pr71-autopilot-1788736965`; matching recovery branch                                                        | Same-SHA atomic staging race and test are in #71, with additional failed-staging cleanup.                                                                                                                                                                   |
| `pr-53-canary-collector`; `joep/che-199-runtime-canary-collector`; `feat/gro2-1724-ai-runtime-observability` | #53/#59 own source. Untracked plan/check snapshots are historical evidence, not missing runtime code.                                                                                                                                                       |
| `fix/native-task-stdin-eof-20260909`                                                                         | #77 includes stdin close and cancellation on failure. <!-- allowlist secret -->                                                                                                                                                                             |
| `release/v0.2.1`; `fix/v0.2.2-self-contained`                                                                | #78/#79 landed; preserve references to older release work.                                                                                                                                                                                                  |
| `chore/canonical-project-root-20260906`                                                                      | #64 landed root consolidation; no second product Git root is needed.                                                                                                                                                                                        |
| `chore/commander-heavy-runner-dedup`; `fix/ci-trust-lane-routing`                                            | #67/#69 own CI deduplication and trust boundaries.                                                                                                                                                                                                          |
| `docs/commander-extensibility-boundary`; `feat/che-243-standalone-boundary`                                  | #62/#63 own core/provider/extension separation.                                                                                                                                                                                                             |
| `feat/execution-identity-envelope-20260906`                                                                  | #72 owns protocol identity and credential lifecycle validation.                                                                                                                                                                                             |
| `fix/56-request-scoped-budget`; `fix/canary-fixture-http-boundary-20260906`                                  | #58/#60 own the changes.                                                                                                                                                                                                                                    |
| `fix/artifact-builder-isolation`; `fix/pr68-same-sha-release-tree`                                           | #68/#71 own the implementations.                                                                                                                                                                                                                            |
| `recovery/stash-che-202-r7`                                                                                  | One wording clarification in an old plan; current security docs and screen backend selection already require explicit X11.                                                                                                                                  |
| `recovery/git-truth-20260902`                                                                                | Historical local plans and convergence notes. Preserve as recovery context, not current source authority.                                                                                                                                                   |
| `recovery/20260911/chefgroep-commander-76971525` and dirty root `.gitignore`                                 | Local `bin`/`runtime` ignore preferences remain preserved in the original checkout.                                                                                                                                                                         |
| `publish-6844bbca-20260911`, `publish-74bf5a88-20260911`                                                     | Preservation copies of the scheduler/workspace work above; generated egress output and hook artifacts are not product changes.                                                                                                                              |

## Closed-unmerged PRs

| PR                               | Outcome                                                                                                                                  |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| #15 screen capture               | Replaced by #17, then hardened by #26; do not revive the old stacked base.                                                               |
| #32 and #39 CE truth refresh     | Superseded by #33 and subsequent source/workspace documentation; dated check snapshots are not current proof.                            |
| #35 Cloud Agent environment docs | Instructions and Node/FTS5 guidance are present in `AGENTS.md`, `docs/CLOUD_AGENT.md` and the environment learning.                      |
| #48 CodeFactor                   | Optional object-spread simplifications, with no behavioral change or missing foundation capability. Retained as closed advisory cleanup. |
| #70 same-SHA artifact tree       | Follow-up delivered by #71, including race and cleanup regressions.                                                                      |

## Verification and remaining acceptance

The recovered filtering tests fail on the unmodified coordinator and pass after
reconciliation. Disk-backed tests cover successful, failed and unknown verifier
results and successful rollback. The existing workspace tests must continue to
retain rollback receipt references and reject concurrent drift.

PR #80's delayed-wait test now holds an unfinished job under a simulated clock;
a mutation that subtracts elapsed time twice fails it. Sleeping until after job
exit could not prove that property because exit takes precedence over budget.

Local Node verification must use the supported runtime. The laptop's ambient
Node 26/npm route rejected artifact fixtures with `EALLOWSCRIPTS`; `/usr/bin/node`
is Node 22.22.1. The distro Node 22 binary lacks TypeScript stripping; focused tests also run on
the installed Node 26 runtime. Rust, native binary building and container checks
belong to CI.
Exact-head results are in GitHub, never inherited from a previous head.

The [real installed-agent canary](audit/2026-09-11-v0.2.2-real-agent-canary.md)
now proves #57 on published v0.2.2 through both client paths.

The following acceptance is deliberately still open:

- #55: selectable Commander in ordinary ChatGPT web, with first-party App metadata
  and the permitted read/write flow; a tunnel alone does not satisfy it;
- fresh vendor-off, rollback, staged fleet and retirement evidence.

Those are runtime/product acceptance gates. No vendor service was modified and
no fleet deployment is implied by this source reconciliation.

## Open unique heads (2026-09-12)

Do not open a second pull request for heads that already have drafts #90–#94.
M4-aligned unique work on those drafts is #90 (CHE-222 hop-auth) and #94
(CHE-165 native snapshots). This record does not mark those Linear issues Done.

### Parked M5 fabric

PRs #93 (CHE-191), #92 (CHE-192), #91 (CHE-193), and
`fix/daytona-computer-use-readiness` stay parked until an operator records an
unpark in this file that cites CHE-196 and CHE-200 operational evidence. Linear
status is not that unpark. Daytona remains class A hold-without-PR; do not open
a Daytona pull request from this census.

If M5 is later unparked, land #93 then #92 then #91 serially. Root `package.json`
must keep the union of their lint `node --check` paths and test globs rather
than last-writer-wins squash:

- #93 lint: `packages/policy/src/workload.js`, `packages/policy/src/ledger.js`
- #92 lint: `packages/targets/src/placement.js`, `packages/targets/src/placement-lease.js`
- #91 lint: `packages/evidence/src/index.js`
- #91 tests: `tests/evidence/*.test.mjs` and the `test:evidence` script

Feature remotes prune only after `scripts/classify-unique-refs.mjs` reports
class B versus named `origin/main`. Never delete `recovery/*` because ahead-count
looks stale. Never `git worktree remove --force` a linked worktree whose dirty
state is not this agent's (see `docs/reviews/40-REVIEW.md`). `cursor/*-8400`
remotes that still differ in `.cursor/settings.json` are not land candidates and
are not auto-pruned as empty.
