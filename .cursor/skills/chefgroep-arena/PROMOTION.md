# Promotion — ChefGroep skills

This overlay is the **tracked seed** in `chefgroep-commander`. The ChefGroep
meta-skills plugin is not cloned until `CHEFGROEP_SKILLS_REPO` or
`CHEFGROEP_SKILLS_GIT_URL` is set (`scripts/sync-chefgroep-skills.sh`).
Generated plugin trees stay gitignored under `.cursor/plugins/chefgroep-skills/`.

## What to copy

Copy this directory into the meta-repo as `skills/chefgroep-arena/`:

- `SKILL.md` (frontmatter + procedure)
- `USAGE.md`
- `references/*.md`
- this file, or fold it into the plugin README

Keep YAML frontmatter (`name`, `description`, `owner`, `plane`, `domain`).
Keep `invocable-by` so Pi, Codex, Claude, and Cursor can all load it.

## What not to copy

- Cursor Task slugs (`cursor-grok-*`)
- Cursor plugin enablement, `.cursor/settings.json` CE toggles, `cursor-agent`
- Commander-only helpers (`verify-chefgroep-commander`, `packages/`, `scripts/`)
- Arena scratch, PR numbers, baker SHAs, `/tmp/arena-*` paths as if they were API

`verify-chefgroep-commander` stays a **Commander-local** skill. Point at it from
this overlay; do not move its helper into the meta-repo.

## After the plugin owns the body

1. Land the copy in the meta-repo and sync it in Cloud via `CHEFGROEP_SKILLS_*`.
2. Replace this seed's procedure with a short satellite (same shape as
   `.cursor/skills/chefgroep-commander-compound-engineering/`): facts that
   are repo-only, plus `extends` / pointer at the plugin skill.
3. Keep trigger keywords in **both** descriptions until the plugin is the
   default load path in every harness ChefGroep uses.

## Invariants that must survive copy

- Coverage vs same-brief is a mode switch, not a nickname for `/arena`.
- File-ownership walls; coordinator-owned `package.json` glob/lint.
- SHA-scoped judge; re-gate after tip moves.
- Restore generated `docs/audit/egress-scan.json`; never `git add -u` after
  `npm test`.
- Parent opens PRs; bakers push only.
- No fleet migration from a feature PR.
- `kater_pr_gate`, not `ce-babysit-pr`.
