# Canonical source

`.cursor/skills/chefgroep-arena/` in `GroepOnline/chefgroep-commander` is the
single source of truth for the ChefGroep arena overlay.

The copies under `/home/jan/.worktrees/commander-pr*/` are byte-identical
PR-worktree snapshots from 2026-10-30. They are historical checkouts, not
independent sources: do not edit them to change arena behaviour.

Verify drift with:

```bash
python3 scripts/check_arena_skill_drift.py
```

Exit 0 means every discovered copy matches the canonical tree; exit 1 lists
the divergent files. The donor `/arena` skill in `chefgroep-skills` is a
separate upstream skill and is intentionally not compared.
