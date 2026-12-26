# Canonical source

`.cursor/skills/chefgroep-arena/` in `GroepOnline/chefgroep-commander` is the
single source of truth for the ChefGroep arena overlay.

Worktree copies under `../worktrees/chefgroep-commander/*/.cursor/skills/chefgroep-arena`
are checkouts, not independent sources: do not edit them to change arena behaviour.
Set `ARENA_WORKTREES_ROOT` to audit copies that live elsewhere.

Verify drift with:

```bash
python3 scripts/check_arena_skill_drift.py
```

Exit 0 means every discovered copy matches the canonical tree, 1 lists the
divergent files, and 2 means nothing could be compared (missing worktrees root
or no copies) — never read that as "no drift". The donor `/arena` skill in
`chefgroep-skills` is a separate upstream skill and is intentionally not compared.
