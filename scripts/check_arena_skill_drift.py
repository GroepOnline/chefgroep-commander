#!/usr/bin/env python3
"""Read-only drift check: canonical chefgroep-arena vs PR worktree snapshots."""
from __future__ import annotations

import hashlib
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CANON = ROOT / ".cursor/skills/chefgroep-arena"
# Linked worktrees live beside the checkout under ../worktrees/chefgroep-commander/
# (never nested inside the product checkout; the retired ~/worktrees root is a
# sentinel file). Point ARENA_WORKTREES_ROOT elsewhere to audit another host.
WORKTREES_ROOT = pathlib.Path(
    os.environ.get("ARENA_WORKTREES_ROOT", ROOT.parent / "worktrees" / "chefgroep-commander")
)
GLOB = "*/.cursor/skills/chefgroep-arena"

# Behaviour-defining files only. Metadata added after the PR snapshots
# (CANONICAL_SOURCE.md, icon.svg) is intentionally not required in snapshots.
REQUIRED = (
    "SKILL.md",
    "PROMOTION.md",
    "USAGE.md",
    "references/baker-contract.md",
    "references/judge-contract.md",
    "references/coordinator-checklist.md",
    "references/coverage-mode.md",
)


def digest(root: pathlib.Path) -> dict[str, str]:
    return {
        rel: hashlib.sha256((root / rel).read_bytes()).hexdigest()
        for rel in REQUIRED
        if (root / rel).is_file()
    }


def main() -> int:
    if not CANON.is_dir():
        print(f"canonical skill missing: {CANON}")
        return 1
    if not WORKTREES_ROOT.is_dir():
        # Fail closed: "found nothing to compare" must never read as "no drift".
        print(f"worktrees root missing: {WORKTREES_ROOT} (set ARENA_WORKTREES_ROOT)")
        return 2
    base = digest(CANON)
    snapshots = sorted(WORKTREES_ROOT.glob(GLOB))
    if not snapshots:
        print(f"no worktree copies of the arena skill under {WORKTREES_ROOT}")
        return 2
    bad = 0
    for root in snapshots:
        if not root.is_dir():
            continue
        other = digest(root)
        for key in REQUIRED:
            if base.get(key) != other.get(key):
                bad += 1
                print(f"DRIFT {root}: {key} (missing or differs)")
    print(f"checked canonical ({len(base)} files) against {len(snapshots)} worktree paths; drift={bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
