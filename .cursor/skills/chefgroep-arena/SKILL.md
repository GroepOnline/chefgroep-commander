---
name: chefgroep-arena
description: >-
  ChefGroep coverage or same-brief arena: isolated worktrees, SHA-scoped
  judge, parent opens PRs. Use for /arena, /chefgroep-arena, verschillende
  cases, coverage arena, parallel Linear CHE cases, or fan-out candidates
  in this repo. Overlay of donor /arena; portable seed for ChefGroep skills.
owner: chefgroep
plane: company-control
domain: agent-runtime
role: overlay
extends: arena
invocable-by:
  - user
  - agent
disable-model-invocation: false
last_reviewed: '2026-09-12'
---

# ChefGroep arena

Donor `/arena` (poteto) is **same-brief** fan-out: N attempts at one task, pick a
base, graft losers. This overlay keeps those phases and adds Commander
invariants plus **coverage** mode.

This directory is the tracked seed. Copy it into the ChefGroep skills plugin
later (`PROMOTION.md`). Do not copy Cursor Task slugs (`cursor-grok-*`).

Read `references/coverage-mode.md`, `references/baker-contract.md`,
`references/judge-contract.md`, and `references/coordinator-checklist.md`
before spawning bakers.

## Trigger

Use this skill when the user asks for `/arena`, `/chefgroep-arena`,
`verschillende cases`, a coverage arena, or N parallel Linear CHE slices.

If the brief is one artifact with competing shapes, run **same-brief**.
If the brief is several different tickets/slices under one quality bar, run
**coverage**. Do not collapse coverage into pick-one-base.

## Modes

| Mode       | Briefs    | Ship                              | Graft                                                             |
| ---------- | --------- | --------------------------------- | ----------------------------------------------------------------- |
| same-brief | identical | one synthesized artifact          | graft losers into the picked base                                 |
| coverage   | distinct  | each SHIP candidate as its own PR | no cross-case graft; coordinator may patch **shared wiring only** |

Coverage signal words: `verschillende cases`, `N parallel tickets`, distinct
`CHE-*` ids, "not five attempts at one brief".

## Hard boundaries

- Do not migrate fleet or restart the installed Desktop Commander service.
- Do not add telemetry, vendor remote, or hosted feature flags.
- Do not expose daemons on public interfaces.
- Do not copy service secrets into child environments by default.
- Do not turn every capability into a new top-level Kater tool.
- Do not spawn `cursor-agent`, enable the Cursor CE plugin, or copy
  `cursor-grok-*` into overlay yaml. Pi / Codex / Claude stay in-session.
- `auto_babysit: false`. Ship with `kater_pr_gate`, not `ce-babysit-pr`.
- GitHub Issues is the tracker; Linear `CHE-*` ids still belong in branch/PR
  titles when the slice maps to one.

## File-ownership walls

Each baker gets a disjoint path set. Bakers must not edit another baker's
tree, `package.json` scripts, or `.husky/`.

The coordinator owns shared wiring bakers cannot touch:

- root `package.json` `lint` (`node --check` list) and `test` globs
- pre-commit / lint-staged
- docs that name more than one slice

If a baker's new `.js`/`.mjs` is missing from `lint`, or its tests sit
outside the hardcoded `npm test` glob, the baker reports the gap. The
coordinator patches wiring on the baker's branch, then **re-gates**.

## SHA-scoped judge

The judge scores the baker commit OID it was given, not a later tip.

After coordinator grafts, the tip is a new SHA. Do not reuse the previous
verdict as exact-head proof. Re-run the required gates on the new OID.

Arena judge SHIP is not the merge `exact-head latch` (`merge-gate` SUCCESS plus
an independent APPROVE on that same PR-head OID).

## Commander gates bakers must not waive (repo-local)

Canonical Cloud/fleet gates:

```bash
npm run lint
COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test
cargo test --workspace --locked
```

Do not export `COMMANDER_*` before the Node suite.

Facts that burned a coverage arena (encode as gates when you can):

1. Root `npm test` is the full gate. Extra `npm test -- path` args append to
   the last `&&` command (`check:convergence`), they do not narrow the
   enumerated glob. Focused iteration is
   `node --test --test-reporter spec <files>`. New `tests/<area>/*.test.mjs`
   is invisible until the coordinator adds it to `package.json`.
2. `npm test` / husky regenerate `docs/audit/egress-scan.json`. The egress
   test must restore that file in `finally` so the suite does not leave
   generated drift. Still never `git add -u`.
3. New package modules must join the `lint` `node --check` list or Cloud lint
   never sees them.

## Phase overlay

Keep donor phases: Frame, Fan out, Cross-judge, Pick, Graft, Verify.
Open a todolist with one entry per phase before spawning.

### Frame

State mode. For coverage, write one brief per case (ticket, invariant, owned
paths, forbidden paths, tests). Derive one shared rubric (3–6 gradeable
criteria). Candidates see only their own brief.

Assign isolated git worktrees (`best-of-n-runner`, or the canonical
project-local `<project>/worktrees/<feature>` layout). Never place a worktree
under OS `/tmp` or `/var/tmp`. Resolve transient arena scratch with
`ARENA_SCRATCH="$(~/.agents/skills/ce-runtime/scripts/ce-runtime-env --scratch)/arena-<slug>"`
and keep notes there. Before every `git` mutation, `git worktree list` and run
`git -C <tree>`.

Select baker routes from the invoking runtime's currently exposed catalog and
active model policy. Do not copy model IDs from another client or synthesize
fallback aliases. If no permitted route is available for a baker or judge lane,
report that lane unavailable. Coverage may mix available model families per case.

### Fan out

Spawn all bakers in one message (`run_in_background: true`). Each baker gets
the baker contract, its brief, its worktree, and must write `STATUS.md` plus
a short rationale (alternatives considered and rejected).

Bakers **push** their branch. Bakers do **not** open PRs.

### Cross-judge

After bakers finish, spawn one readonly judge on a different model family.
Pass rubric + path labels + the exact baker SHAs. Coverage: SHIP or HOLD
**per case**. Same-brief: recommend a base.

Do not spawn the judge while bakers are still writing.

### Pick

Same-brief: pick the base a future maintainer can extend. Prefer the cleaner
boundary when tied.

Coverage: there is no single base. SHIP each case that meets the rubric.
HOLD only that case.

### Graft

Same-brief: fold one or two ideas per loser into the base by hand.

Coverage: do not graft product code across cases. Coordinator may graft
shared wiring (`package.json` lint/test glob, restore `egress-scan.json`)
onto a SHIP branch, then re-gate that branch.

### Verify

Unit/cargo gates are necessary and not live product proof.

Live Commander proof is `.cursor/skills/verify-chefgroep-commander/`
(repo-local): loopback Streamable HTTP (`127.0.0.1`), `/healthz`, then
`POST /mcp`. Never kill the shared Cloud gateway (`127.0.0.1:18791`) by
process name. (repo-local)

Subscribe GitHub CI on each **PR head branch**, not `main`. Do not poll.
`main` subscriptions are one-shot.

## Parent opens PRs

The parent opens PRs after bakers push. In Cursor Cloud that is
`ManagePullRequest` (repo-local); other harnesses use their PR tool. Draft until
acceptance is evidenced, then mark ready.

Cloud Agents follow **this run's** branch template from the Cloud
instructions (prefix/suffix may change per run). Do not copy a previous
run's nonce into the skill or into ChefGroep skills. Include the `CHE-*`
id when the slice has one. Lowercase.

## Outputs

- One synthesis note: mode, base or per-case SHIP/HOLD, grafts, rejections,
  dropouts, baker SHAs vs later tips, verification result.
- Coverage: one draft PR per SHIP case.
- Same-brief: one synthesized artifact on one branch.

After a verified durable lesson from the arena itself, `/ce-compound`
(one learning per run). Recurring rule → `/principle` → encode in structure.
