# Documented solutions

Learnings from verified Commander bugs and design traps. YAML frontmatter uses `module`, `tags`, `problem_type`.

Capture with `/ce-compound` after a real fix. Refresh with `/ce-compound-refresh`.

Learnings:

- `tooling-decisions/ce-work-engine-is-not-cursor-grok.md` — yaml `grok` is grok-cli, not Cursor Grok
- `conventions/merge-gate-is-not-review-decision-or-combined-status.md` — latch is Checks API `merge-gate` plus a newly minted exact-head APPROVE
- `conventions/product-git-is-nested-repo-fast-forward-origin-main.md` — product git is the nested clone; fast-forward by naming `origin/main`
- `environment/node-test-suite-needs-fts5-node-not-exec-daemon-node.md` — Cloud PATH must resolve an FTS5 Node, not `/exec-daemon/node`
- `verification/2026-09-12-unique-diff-census-repeated-git-walks.md` — census cost is repeated git walks; encode live invariants in the harness, not extra FOUNDATION prose
- `conventions/generated-graph-files-conflict-on-every-main-merge.md` — resolve generated-graph merge conflicts by regenerating on the merged tree, never by picking a side
- `environment/github-workflow-push-blocked-for-oauth-apps.md` — workflow-file pushes need a GitHub App with `workflows` permission; OAuth tokens and git-data API are all blocked
- `environment/npm-audit-high-blocks-on-transitive-vuln.md` — `npm audit --audit-level=high` fails on transitive advisories; fix is the `package.json` override plus regenerated lockfile in one commit
- `release/version-bump-required-when-the-version-tag-exists.md` — `readiness` fails when product source changes after the version's own tag; bump every synced manifest, then verify with `scripts/ci/release-tag-ownership.mjs`
- `ci/ci-failure-ledger-collapses-duplicates-by-rest-title.md` — ledger dedup must use the REST issue list (search misses `(...)` titles); the close cap is explicit and the deferred remainder is reported
- `ci/publication-probe-absent-vs-attestation-gap.md` — a nightly red probe with no release and no GHCR manifests is an unpublished tag, not a failed attestation; after publish, name the issuer or digest gap and keep verification fail-closed
- `ci/git-auto-maintenance-races-fixture-cleanup.md` — a successful fixture commit starts detached `git maintenance run --auto` (git ≥2.47) that races recursive cleanup; set `maintenance.auto=false` in the fixture, keep cleanup strict
- `ci/sigterm-receipt-created-before-written.md` — a fixture that appends in its SIGTERM handler can be starved between open and write past the 250 ms SIGKILL grace; preopen the receipt and issue one `writeSync`
- `ci/canary-roundtrip-timeout-under-shared-runners.md` — dual gateway+stdio canary needs a 60s wall clock; 15s cancels a correct pass around 24s on shared runners
- `ci/release-identity-worker-dependency-copies.md` — exclude installed Worker dependencies when copying gateway release fixtures; verify contents instead of imposing a flaky timing threshold
- `ci/native-provenance-fixture-dependencies.md` — use isolated minimal npm manifests for backend provenance only; keep full exact-head determinism and native smoke
- `ci/legacy-machine-task-status-race.md` — hold the fake task through the running observation, then wait for a bounded terminal status
