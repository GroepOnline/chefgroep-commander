---
title: Product git is nested repo/; fast-forward by naming origin/main
date: 2026-09-02
category: conventions
module: product-git
problem_type: convention
component: development_workflow
severity: high
applies_when:
  - fast-forwarding Commander main after origin moved
  - parking dirty files before a fast-forward
  - adding worktrees or recovery branches
  - squash-merging after GitHub update-branch
  - committing from the wrapper directory
tags:
  - product-git
  - origin-main
  - worktree
  - husky
  - exact-head
  - review-commit-id
  - wrapper
  - stash
---

# Product git is nested repo/; fast-forward by naming origin/main

> **Historical layout, superseded 2026-09-06.** The product Git root is now
> the checkout root returned by `git rev-parse --show-toplevel` on the current
> device. Do not recreate the wrapper or `repo/` nesting. Current placement and
> preservation guidance: `docs/WORKSPACE.md`. The actor-split example below is
> historical, not approval authority; current independent-review policy requires
> actual trust-domain isolation, not merely two logins on one builder machine.

## Context

The GroepOnline product clone lives in a nested directory named repo, under a parent wrapper checkout. That wrapper git ignores the nested product directory, has no remotes, and must not be pushed. Agents that treat the wrapper as the product remote, or that run unadorned `git pull` / `git merge --ff-only` on `main`, follow the wrong ref. On this clone `branch.main.merge` has pointed at the open Cloud-Agent feature branch `cursor/setup-cloud-environment-e986` (GroepOnline/chefgroep-commander#46) while `origin/main` was already ahead. Dirt on `main` also blocks a fast-forward, and a pre-fast-forward husky run is the wrong place to park recovery.

A second proof trap showed up on the same restore: after GitHub `update_pull_request_branch`, an old APPROVE kept its review id and `submitted_at` while GitHub rewrote `commit_id` onto the new head. That is not a new exact-head APPROVE.

## Guidance

Treat three identities as distinct: wrapper git, product git (the nested clone), GitHub `origin/main`. Operate only in product git for Commander code and durable CE artifacts.

### 1. Fast-forward `main` by naming `origin/main`

After `git fetch origin`, fast-forward with an explicit ref:

```bash
git merge --ff-only origin/main
```

Do not use unadorned `git pull` or `git merge --ff-only` on `main` in this clone. `branch.main.merge` can point at a feature branch (verified: `refs/heads/cursor/setup-cloud-environment-e986`). Naming `origin/main` is the SSOT for GitHub `main`.

### 2. Park dirt, then fast-forward, then recover from the new tip

A dirty `main` cannot fast-forward. Copy unique files out of the product tree (CE scratch or a wrapper-ignored path), restore generated dirt such as `docs/audit/egress-scan.json` to HEAD, reach a clean tree, fast-forward, then create recovery branches from **today's** tip. Do not commit recovery while still sitting on the pre-fast-forward tip: that commit's parent is stale, and the old husky path ran the full suite without Git isolation.

Current `.husky/pre-commit` unsets hook-local `GIT_*` then runs `lint-staged`, `typecheck`, and `npm test`. Never `--no-verify`. After a hook or smoke that rewrites `docs/audit/egress-scan.json`, restore that tracked file to HEAD; do not commit the generated timestamp.

### 3. Keep worktrees outside the product root

Add worktrees under the wrapper checkout's worktrees directory, not nested inside the product clone. Nested product worktrees look like a second checkout and are easy to `git add` as a gitlink. Do not add the nested product directory from the wrapper. Do not push the wrapper.

### 4. A rewritten review `commit_id` is not a new APPROVE

After GitHub updates a PR branch onto a new `main`, enumerate reviews on the **live** `headRefOid`. An APPROVE whose review id and `submitted_at` predate the update, even when `commit_id` now equals that OID, is a retargeted object. Mint a **new** independent APPROVE after `merge-gate` is `success` on that OID.

Prove the latch from the Checks API (`name==merge-gate`, `conclusion==success`, `head_sha` equals live `headRefOid`) plus that new APPROVE. GraphQL `reviewDecision`, combined statuses, and `kater_pr_gate` are not the latch. Cite PR numbers, not pre-squash SHAs.

INTERIM actor split, without `gh auth switch`: ChefGroep-authored PRs get independent APPROVE from MisterWanted (`chef-gh`). MisterWanted-authored PRs use `chef-approve-independent` (ChefGroep token in a subshell).

## Why This Matters

Wrong git identity fails **open** in this checkout: a pull that follows `branch.main.merge` can fast-forward `main` onto an open feature branch, or refuse to move while claiming to track `origin`. Committing wrapper metadata, a nested worktree, or generated `egress-scan.json` pollutes product history. Treating a retargeted APPROVE as exact-head proof would squash a head that never received a real independent review.

## When to Apply

- Any fast-forward, stash drop, or recovery-branch create on this checkout.
- Opening a worktree for an open PR (#46, #45, or a later stack).
- After GitHub `update_pull_request_branch` or a rebase onto `main`.
- Before squash-merge under the exact-head latch.
- When husky blocks a docs-only or recovery commit: fix Node/isolation, restore generated audit JSON, retry with hooks on.

## Examples

### Wrong vs right fast-forward

**Wrong**

```bash
git pull
git merge --ff-only
# follows branch.main.merge → feature branch, not origin/main
```

**Right**

```bash
git fetch origin
git merge --ff-only origin/main
```

### #49 — latch then squash (verified land)

GroepOnline/chefgroep-commander#49 squash-merged 2026-09-02 onto `main`. Per this session: park dirt first, fast-forward by naming `origin/main`, then prove `merge-gate` SUCCESS plus independent MisterWanted APPROVE on that ChefGroep-authored head, then squash with `--match-head-commit`. Cite #49, not the pre-squash SHA.

### #46 — retargeted APPROVE is not the latch (open as of 2026-09-02)

After #49 landed, GroepOnline/chefgroep-commander#46 was behind, then GitHub updated its head. An older MisterWanted APPROVE kept the same review id and `submitted_at` while `commit_id` now matched the new head. That is not a new exact-head APPROVE. Do not squash until `merge-gate` is `success` on the live OID **and** a newly submitted independent APPROVE covers that OID. As of this writing #46 remains OPEN.

## Related

- `CONCEPTS.md` — `merge-gate` and `exact-head latch`
- `.compound-engineering/artifacts/solutions/conventions/merge-gate-is-not-review-decision-or-combined-status.md` — how to read the latch
- `.husky/pre-commit` — unsets `GIT_*`, then typecheck and `npm test`
- GroepOnline/chefgroep-commander#49 — squash-merged 2026-09-02; verified git-truth land
- GroepOnline/chefgroep-commander#46 — OPEN as of 2026-09-02; retargeted APPROVE is not the latch
