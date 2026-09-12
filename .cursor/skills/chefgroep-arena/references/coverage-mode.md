# Coverage mode

Use when the user wants N **different** slices, not N attempts at one brief.

## Frame

Write a shared rubric (quality bar) and N disjoint briefs. Each brief names:

- Linear `CHE-*` id when one exists
- Invariant / acceptance in one paragraph
- Owned paths (directories the baker may edit)
- Forbidden paths (`package.json` scripts, other cases, fleet/deploy live state)
- Tests the baker must add under a glob that already exists, or a note that
  the coordinator must extend `package.json`

## Fan out

One isolated worktree and branch per case. Same quality rubric. Different
product code.

## Judge

SHIP or HOLD **per case**. A HOLD on case C does not rewind case A.

Independent mutation or lint of another case's tree is expected to fail;
that is the wall working.

## Graft

Do not merge product ideas across cases. Shared wiring the bakers were
forbidden to touch (`lint` `node --check` list, `npm test` glob) is a
coordinator graft on that case's branch, followed by a re-gate of **that**
SHA.

## Ship

Parent opens one draft PR per SHIP case. Do not squash five tickets into
one synthesized tree.
