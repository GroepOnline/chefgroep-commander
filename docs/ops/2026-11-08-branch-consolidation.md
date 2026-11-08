# Commander branch and plugin consolidation — 8 November 2026

The live branch cleanup completed at `2026-11-08T08:27:10Z`: **33 heads became
2**, retaining `main` and the operational `ci-failure-ledger`. All 31 removed
heads remain recoverable at `refs/tags/archive/commander-20261108/<original-name>`.
The [machine-readable receipt](2026-11-08-branch-consolidation.json) records each
exact SHA, disposition and source evidence. Its counts describe the completed
cleanup before the new integration branch is opened.

## Why the old branches were not merged again

The audit inventoried all 293 PRs and found zero open PRs. It compared exact
source heads with current main `1b53ef27558059236b4697b4a3c8a6cf12db250f`, using
the GitHub API and an independent full-history Git mirror. Ahead/behind counts
alone did not establish missing work after the previous squash integrations.

The head of [PR #320](https://github.com/GroepOnline/chefgroep-commander/pull/320),
`a98995bae503e5672ff9c333f5b62e21a956c26b`, and its squash commit
`3af1d47b1703317a3024697fe96acb50b0435be2` have the identical tree
`58f161c112375b96f91395574377e9dcabba6761`. That squash is an ancestor of main.

| Disposition                         | Heads | Preserved result                                                                         |
| ----------------------------------- | ----: | ---------------------------------------------------------------------------------------- |
| Exact heads integrated through #320 |    12 | Commit ancestry plus identical squash tree                                               |
| Selected graph syntheses            |     2 | Source-control and hash-chain behavior in current graph                                  |
| Evolved implementations             |     2 | Hardened Sailboxes provider and release companion packager                               |
| Selectively integrated work         |     2 | Chosen showcase and security fixes; unrelated dependencies and weaker proposals excluded |
| Superseded work                     |     4 | Existing label validation, repository automation, release and search behavior            |
| Historical artifacts                |     2 | Only build outputs or a machine-local dependency link                                    |
| Unselected arena experiments        |     7 | Exact source archived; no unreviewed alternate runtime introduced                        |

The old verification salvage head contains 637 changed files, all under
`target/`; this was checked with full Git history rather than assuming the
Compare API's 300-file page was complete. The bearer-scheme salvage head changes
only a machine-local `node_modules` symlink. Neither contains a missing product fix.

## Deletion and recovery evidence

Every archive was created and read back before deletion. Immediately before each
delete, the operation rechecked the archive, source head and absence of open PRs.
It aborted on mismatch. After deletion it rechecked the archive and the complete
branch list. An independent second read verified all 31 archive SHAs and both
surviving heads. No archive-tag trigger publishes artifacts or schedules the
primary CI lane.

To inspect an archived head, fetch its exact tag and verify it against the JSON
receipt before creating a new working branch. Example:

```bash
git fetch origin refs/tags/archive/commander-20261108/fix/oauth-verification-20261107
git rev-parse FETCH_HEAD
# Expected: b4be42c07acc29255045a676afd61bab8a1dddd7
git switch -c review/archived-oauth FETCH_HEAD
```

`ci-failure-ledger` is owned by the live failure-ledger workflow. The ref
classifier now preserves it before attempting product ancestry or diff analysis,
including when it has no common product ancestor. Evaluation requires that
operational refs remain non-prunable and non-landable. Retiring an old optional
Daytona branch no longer makes an otherwise healthy census fail.

## One integration lane and complete plugin source

The containing PR groups the remaining source work: branch-preservation guards,
publication-probe admission, and complete first-party Commander skill packaging.
The portable package now retains each skill's references, agent metadata and
assets, rejects symlinks and special files, and validates all inputs before
creating an exclusive output directory. Package regression tests compare support
files byte-for-byte and exercise nested binary assets and linked-path refusal.

The ten canonical skills remain in `packages/plugin/skills`. Marketplace
distribution must pin the merged source SHA and verify every copied file against
that source. The Marketplace wrapper and historical Plugin Creator mirror have
different roles; a GitHub merge alone is not evidence of an installed or
authenticated ChatGPT app.

Related work: [1GR-598](https://linear.app/1groeponline/issue/1GR-598),
[1GR-596](https://linear.app/1groeponline/issue/1GR-596),
[1GR-112](https://linear.app/1groeponline/issue/1GR-112).
