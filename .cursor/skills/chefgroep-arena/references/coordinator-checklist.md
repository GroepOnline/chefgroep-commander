# Coordinator checklist

Parent agent, not bakers.

## Before spawn

- [ ] Mode chosen (coverage vs same-brief) and written down
- [ ] Disjoint path sets; `package.json` marked coordinator-owned
- [ ] Isolated worktrees (`git worktree list`); one `git -C <tree>` per tree
- [ ] Rubric is gradeable
- [ ] Baker contract attached verbatim (focused tests = `node --test`, not `npm test --`)

## After bakers

- [ ] Read every candidate, not only STATUS
- [ ] Judge ran on baker SHAs
- [ ] Wiring gaps (`lint` list, `npm test` glob) patched on the case branch
- [ ] `docs/audit/egress-scan.json` restored if the suite rewrote it
- [ ] Re-gate every branch whose tip moved
- [ ] Parent opened draft PRs (`ManagePullRequest`); bakers did not
- [ ] Live MCP proof via `verify-chefgroep-commander` when the slice changes
      gateway/runtime behavior
- [ ] GitHub CI subscribed on each **head branch**, not `main`
- [ ] No `ce-babysit-pr`; `auto_babysit: false`

## Before any coordinator commit

- [ ] `git rev-parse --show-toplevel` is the intended product root, not a
      leftover arena worktree
- [ ] `git branch --show-current` is the intended branch
- [ ] Scratch (`/tmp/arena-*`) is not a checkout you commit from

## Do not

- `git add -u` after `npm test`
- Reuse a judge verdict on a newer SHA
- Graft product code across coverage cases
- Kill `127.0.0.1:18791` by process name
- Feature-PR a fleet migration
- Bake a Cloud run nonce into a portable ChefGroep skill
