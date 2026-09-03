---
title: Merge latch is merge-gate check-run plus exact-head APPROVE
date: 2026-08-30
last_updated: 2026-09-02
category: conventions
module: merge-gate
problem_type: convention
component: development_workflow
severity: high
applies_when:
  - evaluating whether a GroepOnline PR is merge-ready
  - GraphQL reviewDecision is empty or stale
  - kater_pr_gate fails with JSON-RPC Session not found
  - GitHub combined commit status lists only CodeRabbit
  - GitHub update-branch rewrites an old APPROVE commit_id
tags:
  - merge-gate
  - review-decision
  - exact-head
  - pr-merge
  - github-checks
  - independent-review
  - kater-pr-gate
  - combined-status
---

# Merge latch is merge-gate check-run plus exact-head APPROVE

## Context

Commander merge policy is an **exact-head latch**, not a GitHub GraphQL mood and not a Kater RPC. `CONCEPTS.md` defines `merge-gate` as a required CI job that fails closed unless the exact PR head satisfies that policy, and states that independent review must cover the same commit OID. GraphQL `reviewDecision` may stay empty or stale; the review's commit OID is the proof (`CONCEPTS.md:39-41`). `STRATEGY.md` restates the same two conjuncts as a key metric: required `merge-gate` SUCCESS and independent APPROVE on the same PR-head OID (`STRATEGY.md:23`).

That latch is easy to miss-prove. Combined commit statuses, `gh pr list --json reviewDecision`, and Kater's `kater_pr_gate` are all tempting shortcuts. On 2026-08-29 they were all unusable or misleading at once: Kater MCP returned JSON-RPC `Session not found`; GraphQL `reviewDecision` was empty (not a no-review); GitHub MCP `get_status` / combined statuses showed only CodeRabbit. The Checks API still listed `merge-gate` as success. The working method used to land GroepOnline/chefgroep-commander#26 and later #49: `merge-gate` conclusion `success` on the live head via check-runs, plus an independent APPROVE whose `commit_id` equalled `headRefOid` **and** was newly submitted for that head, then squash.

This is workflow knowledge, not a code defect. The fail-closed job already exists. The gap is how agents **read** the latch when the usual helpers are down or lie by omission.

Do not treat GroepOnline/chefgroep-commander#31 as unlanded. It was merged 2026-08-29T22:26Z. A review on a SHA is not a merge; verify `mergedAt` on the live object before citing a land.

## Guidance

Prove the latch from GitHub's **Checks API** plus **review objects**, then squash only when both conjuncts match the live head. Do not wait on Kater. Do not treat an empty `reviewDecision` as missing review. Do not use combined statuses as `merge-gate` evidence. Do not `gh pr checks --watch` (notify-first; one-shot snapshots only).

### 1. Read `merge-gate` from check-runs on the live head

The required job is named `merge-gate` (`.github/workflows/ci.yml:222`). Filter check-runs on the PR's current `headRefOid`:

```bash
chef-gh api "repos/GroepOnline/chefgroep-commander/commits/${HEAD}/check-runs" \
  --jq '.check_runs[] | select(.name=="merge-gate") | {name,head_sha,status,conclusion}'
```

Latch the job only when `head_sha` equals the live `headRefOid` **and** `conclusion` is `success`. A success on a previous OID after a rebase, docs push, or GitHub `update_pull_request_branch` is stale.

Live `ci.yml` top-level jobs are `quality`, `node-tests`, `node-compat`, `native`, `security`, `artifact-smoke`, and the aggregator `merge-gate` (`tests/ci/merge-gate.test.mjs:30`). Other workflows (for example `release-artifact.yml` job `build`) and third-party apps are not this workflow's aggregator. Do not substitute them for `merge-gate`. Ignore older solution snippets that still say the aggregator `needs: [baseline]`.

### 2. Know how `merge-gate` fail-closes (so a missing or skipped check is not a pass)

The job is written to **post a conclusion even when a mandatory job failed**, then refuse unless every `needs.*.result` was `success`:

```221:244:.github/workflows/ci.yml
  merge-gate:
    name: merge-gate
    if: always()
    needs: [quality, node-tests, node-compat, native, security, artifact-smoke]
    runs-on: ${{ github.event_name == 'pull_request' && fromJSON('["self-hosted","Linux","X64","pr-isolated"]') || fromJSON('["self-hosted","Linux","X64","heavy"]') }}
    timeout-minutes: 5
    steps:
      - name: Require every mandatory job to succeed
        env:
          QUALITY_RESULT: ${{ needs.quality.result }}
          NODE_RESULT: ${{ needs.node-tests.result }}
          NODE_COMPAT_RESULT: ${{ needs.node-compat.result }}
          NATIVE_RESULT: ${{ needs.native.result }}
          SECURITY_RESULT: ${{ needs.security.result }}
          ARTIFACT_RESULT: ${{ needs.artifact-smoke.result }}
        run: |
          set -euo pipefail
          for result in "$QUALITY_RESULT" "$NODE_RESULT" "$NODE_COMPAT_RESULT" "$NATIVE_RESULT" "$SECURITY_RESULT" "$ARTIFACT_RESULT"; do
            if [ "$result" != "success" ]; then
              echo "merge-gate blocked: mandatory job result was $result"
              exit 1
            fi
          done
          echo "merge-gate passed: all mandatory jobs succeeded"
```

Fail-closed pieces pinned by `tests/ci/merge-gate.test.mjs:32-38`:

- `if: always()` (`.github/workflows/ci.yml:223`) — the job still runs when a needed job fails or is cancelled, so the required check is a real failure instead of a skip.
- `needs: [quality, node-tests, node-compat, native, security, artifact-smoke]` (`.github/workflows/ci.yml:224`) — it waits for every mandatory job.
- each `*_RESULT != "success"` — any non-success `needs.*.result` (`failure`, `cancelled`, `skipped`) blocks the gate.

The job then `exit 1` (`.github/workflows/ci.yml:241`). That line is in the workflow.

A skipped `merge-gate` is not SUCCESS. Pending is not SUCCESS. Combined-status silence is not SUCCESS.

### 3. Read independent APPROVE from review `commit_id`, not `reviewDecision`

Empty GraphQL `reviewDecision` (including `gh pr list --json reviewDecision`) is **not** a no-review. Enumerate reviews and require an APPROVE whose `commit_id` equals the live `headRefOid` (`chef-gh api repos/.../pulls/{n}/reviews`). Author of the PR is not independent review; the latch needs another actor's APPROVE on that OID (`CONCEPTS.md:41`).

After rebase, a new push, or GitHub `update_pull_request_branch`, discard old APPROVEs. GitHub may rewrite `commit_id` on an existing review object onto the new head while keeping the same review id and `submitted_at`. That retarget is **not** a newly minted exact-head APPROVE. Mint a new APPROVE after `merge-gate` is `success` on today's head.

INTERIM actor split, without `gh auth switch`: ChefGroep-authored PRs get independent APPROVE from MisterWanted (`chef-gh`). MisterWanted-authored PRs use `chef-approve-independent` (ChefGroep token in a subshell).

### 4. When Kater is down, skip `kater_pr_gate` — do not stall

`kater_pr_gate` is a convenience overlay, not the policy. JSON-RPC `Session not found` means the MCP session is gone, not that the PR is ungated. Continue with check-runs + review OID. Do not open a poll loop on Kater, GitHub checks, or `gh pr checks --watch`.

### 5. Squash with the actor that can merge this PR

#26 and #49 were ChefGroep-authored and did not touch `.github/workflows/` on the squash that landed. Squash with the GitHub actor that can merge this PR. PRs that change workflows may still hit an OAuth `workflow` scope gap on some tokens; that is an operator token constraint, not Commander CI. Do not force-push main.

Cite **PR numbers** for "fixed in" / "landed". Squash-merge rewrites SHAs. A pre-squash head is historical evidence for that land, not a durable "fixed in" pointer.

## Why This Matters

Wrong evidence sources fail **open** in practice even when CI fail-closes:

- Combined statuses omit GitHub Actions. This session saw only CodeRabbit there while check-runs already had `merge-gate` SUCCESS. Treating statuses as the latch would have blocked a legal merge or, worse, taught agents that "no statuses" means "no CI".
- Empty `reviewDecision` looks like "no approval". `CONCEPTS.md:41` says that field may stay empty or stale; the review OID is the proof. Waiting for GraphQL `APPROVED` stalls merge-ready PRs indefinitely.
- A retargeted APPROVE looks exact-head in the Reviews API after `update_pull_request_branch`. The stale `submitted_at` is the tell. Squashing on that object would land a head that never received a real independent review.
- Kater-down (`Session not found`) is an MCP outage. If landing stops until `kater_pr_gate` returns, Commander cannot ship when the overlay is dark — the opposite of a first-party latch.
- `gh pr checks --watch` violates notify-first CI. It is a poll loop, not proof.

The workflow's `always()` + explicit `exit 1` only helps if someone **looks at that named check-run**. If GitHub requires the check named `merge-gate`, agents still have to query the Checks API on the **current** head.

## When to Apply

- Squash-merging a GroepOnline/chefgroep-commander PR under the exact-head latch.
- `kater_pr_gate` (or Kater MCP) is down, unauthenticated, or returns `Session not found`.
- `gh pr view` / `gh pr list` shows empty or stale `reviewDecision`, but reviews exist.
- GitHub MCP `get_status` or `GET /commits/{sha}/status` disagrees with Actions (typical: third-party apps on statuses, Actions on check-runs).
- After rebase onto `main`, onto the live feature-branch tip, or GitHub `update_pull_request_branch`: old `merge-gate` SUCCESS and old APPROVE objects are invalid even if `commit_id` was rewritten.
- Overlay or stacked PRs: an APPROVE on a SHA without `merge-gate` SUCCESS on **that** SHA is not merge-ready.

## Examples

### #26 — latch proved without Kater (verified land)

GroepOnline/chefgroep-commander#26 squash-merged 2026-08-29. Per that session:

| Probe                                                                      | Result                                              | Use?                 |
| -------------------------------------------------------------------------- | --------------------------------------------------- | -------------------- |
| Kater `kater_pr_gate`                                                      | JSON-RPC `Session not found`                        | No — overlay down    |
| `gh pr list --json reviewDecision`                                         | empty                                               | No — not a no-review |
| Combined statuses / GitHub MCP `get_status`                                | only CodeRabbit                                     | No — not Actions     |
| `chef-gh api …/commits/<head>/check-runs` filtered to `name=="merge-gate"` | `conclusion: success` on the live head              | Yes                  |
| Reviews API APPROVE `commit_id` == `headRefOid`                            | independent APPROVE on that head (session evidence) | Yes                  |
| Squash                                                                     | allowed (#26 did not touch `.github/workflows`)     | Yes                  |

Prefer "#26 squash-merged" as the land citation. Still filter to `merge-gate` for the latch even when other check-run names are present.

### #49 — same latch after `main` moved (verified land)

GroepOnline/chefgroep-commander#49 squash-merged 2026-09-02. ChefGroep-authored README truth-sync. Independent APPROVE from MisterWanted on the live head, then squash. Cite #49, not the pre-squash SHA.

### Wrong vs right proof

**Wrong**

```bash
gh pr list --json number,reviewDecision
# empty reviewDecision → agent concludes "no review"

chef-gh api repos/GroepOnline/chefgroep-commander/commits/$HEAD/status
# CodeRabbit only → agent concludes "CI missing"

# Kater session dead → agent waits or retries kater_pr_gate
# gh pr checks --watch → poll loop, forbidden
# old APPROVE whose commit_id was rewritten after update-branch → fake exact-head
```

**Right**

```bash
HEAD=$(gh pr view 49 --json headRefOid --jq .headRefOid)
chef-gh api "repos/GroepOnline/chefgroep-commander/commits/${HEAD}/check-runs" \
  --jq '.check_runs[] | select(.name=="merge-gate") | {head_sha,status,conclusion}'
# require conclusion==success and head_sha==$HEAD

# chef-gh api repos/.../pulls/49/reviews: APPROVE with commit_id==$HEAD
# and submitted_at after that head existed
# then squash; cite #49, not the pre-squash SHA
```

### #31 — merged 2026-08-29 (previously cited as OPEN in the draft)

Overlay PR GroepOnline/chefgroep-commander#31 merged 2026-08-29T22:26:18Z (`mergedAt` set). The original draft cited it as OPEN to illustrate a half-latch; that example is historical now — treat it as landed and verify any future PR the same way. A half-latch (APPROVE without live-head `merge-gate` SUCCESS) is still not merge-ready.

### #46 — retargeted APPROVE (open as of 2026-09-02)

GroepOnline/chefgroep-commander#46 was updated onto `main` after #49. An older APPROVE kept its review id and `submitted_at` while GitHub rewrote `commit_id` onto the new head. That is not a new exact-head APPROVE. Do not squash while `merge-gate` is missing on the live OID, and do not treat the rewritten object as the second conjunct.

## Related

- `CONCEPTS.md` — `merge-gate` and `exact-head latch` (named check-run + review OID; `reviewDecision` may be empty)
- `STRATEGY.md` — Exact-head latch metric (`merge-gate` SUCCESS ∧ independent APPROVE on the same OID)
- `.github/workflows/ci.yml` — `merge-gate` job (`if: always()`, six mandatory `needs`, non-success `exit 1`)
- `tests/ci/merge-gate.test.mjs` — pins the fail-closed aggregator contract
- GroepOnline/chefgroep-commander#26 — squash-merged 2026-08-29; verified Kater-down land
- GroepOnline/chefgroep-commander#31 — merged 2026-08-29; the draft's "OPEN" example is historical
- GroepOnline/chefgroep-commander#49 — squash-merged 2026-09-02; same latch after `main` moved
- `.compound-engineering/artifacts/solutions/conventions/product-git-is-nested-repo-fast-forward-origin-main.md` — this checkout's product-git identity and retargeted-APPROVE trap
- `.compound-engineering/artifacts/solutions/tooling-decisions/ce-work-engine-is-not-cursor-grok.md` — same overlay campaign, different problem (grok-cli vs Cursor Grok)
