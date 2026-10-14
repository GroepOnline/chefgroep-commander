# Worktree and branch review — 2026-10-14

Read-only census of the 25 registered worktrees and their branches against
`origin/main@1adbbeca`. No branch, worktree or ref was deleted. Purpose: establish
which local work is already superseded before any cleanup.

Base at review time: `origin/main = 1adbbeca` (`fix(release): honor native usage
and apply main publication repairs (#186)`). Method: live latch per worktree
(HEAD, branch, dirty count), PR state via `gh`, the repository census tool
`scripts/classify-unique-refs.mjs --base=origin/main`, and an added line-
containment probe (are the lines a branch adds already present in `origin/main`?).
Squash merges make ahead-count insufficient evidence, so verdicts use content.

## Superseded — already on `origin/main` (13)

| Worktree                              | Evidence                                                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `grpc-js-1.14.5-20260930`             | PR #157 MERGED; lock resolves `@grpc/grpc-js@1.14.5`, identical on main                                               |
| `jwt-strict-base64url-20260930`       | PR #158 MERGED; zero added lines absent from main                                                                     |
| `mcp-fleet-client-auth`               | PR #160 MERGED; its two extra commits are an older observability shape, superseded by main's `fda535f0` consolidation |
| `pr168-ingress-fetch-20261001`        | PR #168 MERGED; only generated-graph fingerprints differ                                                              |
| `pr169-publisher-identity`            | PR #169 MERGED; leftovers are the pre-#186 release-dispatch author                                                    |
| `pr179-consolidate`                   | PR #179 MERGED                                                                                                        |
| `pr182-consolidation-20261011`        | PR #182 MERGED; main contains `negotiateMcpProtocolVersion`                                                           |
| `publisher-attestation-auth-20261012` | PR #184 MERGED (equal to reviewed base); 98% contained                                                                |
| `release-readiness-ancestor-20261012` | PR #185 MERGED                                                                                                        |
| `release-security-20261011`           | PR #183 MERGED; 99% contained                                                                                         |
| `self-improve-audit-symlink-20260930` | PR #156 MERGED; zero added lines missing from main                                                                    |
| `hourly-red-pr166-20261003-b`         | detached at `c3f02e7d`, the merge commit of #168; ancestor of main                                                    |
| `canary-mcp-transport-hardening`      | PR #123 CLOSED; its single added line is already in main                                                              |

## Superseded — closed without merge (3)

`recovery-operator` (#171), `recovery-pr135` (#172) and `recovery-verification`
(#173) are CLOSED and their heads are ancestors of `origin/main`. Their content
was consolidated by PR #179.

## Leftovers — not in `origin/main` (6)

| Worktree                        | State                                    | Note                                                                                                                                                                                                                                       |
| ------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `autoresearch-prepass-20260927` | clean, ahead 0, 6 uncommitted files      | **No longer unique.** Main's `search-core.js` already carries stronger, size-proportional bounded-read hardening (`observedSize` + fail-closed on growth). The tree's variant read the full cap. Superseded by main; discard, do not land. |
| `pr143-arc-oci-20260929`        | detached `8284d00f`, 7 uncommitted files | Superseded by PR #153 (OCI cutover merged `880a43e9`). Main's `merge-gate` uses `always() && !cancelled()`; the dirty copy regresses to `always()`. Do not land.                                                                           |
| `gro2-1727-pr-artifact-trust`   | locked `recovery/*`, 1 ahead             | Self-hosted PR-runner and `pr-isolated`/`artifact-pr` selectors; retired by the OCI cutover (#143/#153). Preserved by name.                                                                                                                |
| `async-execution-scheduler`     | locked `recovery/*`, 20 ahead            | Content superseded by #65/#66; preserved by name.                                                                                                                                                                                          |
| `issue-56-execution-budget`     | locked `recovery/*`                      | Unrelated history: no merge base with main. Preservation only.                                                                                                                                                                             |
| `recovery-stash-che-202-r7`     | locked `recovery/*`                      | Unrelated history: no merge base with main. Preservation only.                                                                                                                                                                             |

`docs/WORKSPACE.md` and `scripts/classify-unique-refs.mjs` remain the authority for
cleanup: `recovery/*` is class C by name, and feature remotes prune only after the
classifier reports class B against a named `origin/main`. This review does not
authorize deletion.

## Remote state

`origin` exposed only 5 non-main branches at review time
(`ci/nightly-publication-probe-187`, `docs/strategy-refresh-20261013`,
`fix/v030-publisher-native-preflight`, `joep/release-convergence-20261014`,
`serena-config-20261014`). The `ssh-origin` remote additionally retains 8
archived/plan refs. A `git fetch origin --prune` during this review removed three
already-deleted remote-tracking refs; `git ls-remote` confirmed those branches no
longer exist on GitHub, and no local branch object was modified.

## Follow-up, not done here

Deleting superseded worktrees or branches is a separate, explicitly authorized
step. Per `AGENTS.md`, do not `git worktree remove --force` a worktree whose dirty
state is not this agent's.
