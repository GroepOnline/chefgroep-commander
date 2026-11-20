#!/usr/bin/env python3
"""Read-only drift check: canonical chefgroep-arena vs PR worktree snapshots."""
from __future__ import annotations

import hashlib
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CANON = ROOT / ".cursor/skills/chefgroep-arena"
WORKTREES_ROOT = pathlib.Path(
    os.environ.get("ARENA_WORKTREES_ROOT", "/home/jan/.worktrees")
)
GLOB = "commander-pr*/.cursor/skills/chefgroep-arena"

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
    base = digest(CANON)
    bad = 0
    for root in sorted(WORKTREES_ROOT.glob(GLOB)):
        if not root.is_dir():
            continue
        other = digest(root)
        for key in REQUIRED:
            if base.get(key) != other.get(key):
                bad += 1
                print(f"DRIFT {root}: {key} (missing or differs)")
    print(f"checked canonical ({len(base)} files) against {len(list(WORKTREES_ROOT.glob(GLOB)))} worktree paths; drift={bad}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
