#!/usr/bin/env python3
"""Fail closed on credential-shaped content in Git's index or tracked worktree.

Shared .githooks kit v1.0.0: unifies the 12-family credential regex from
scan-staged-secrets.sh with Bearer token detection for tracked-file scanning.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

PATTERN = (
    r"(-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----"
    r"|(^|[^A-Za-z0-9_-])(AKIA|ASIA)[0-9A-Z]{16}"
    r"|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}"
    r"|(^|[^A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9]{30,}"
    r"|(^|[^A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{40,}"
    r"|(^|[^A-Za-z0-9_-])xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}"
    r"|(^|[^A-Za-z0-9_-])sk_(live|test)_[A-Za-z0-9]{16,}"
    r"|(^|[^A-Za-z0-9_-])npm_[A-Za-z0-9]{36}"
    r"|(^|[^A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20}"
    r"|(^|[^A-Za-z0-9_-])AIza[0-9A-Za-z_-]{30,}"
    r"|(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}"
    r"|Bearer[[:space:]]+[A-Za-z0-9._-]{20,})"
)

REDACT_PATH = re.compile(
    r"sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}"
    r"|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}"
    r"|tskey-(?:api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}"
    r"|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}"
    r"|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    r"|Bearer\s+[A-Za-z0-9._-]{20,}|BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY",
    re.IGNORECASE,
)

ALLOWLIST_MARKERS = ("allowlist secret", "gitleaks:allow")


def load_exclusions(root: Path) -> set[str]:
    cfg_path = root / ".githooks" / "repo.json"
    if not cfg_path.exists():
        return set()
    try:
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    raw = data.get("secret_scan_exclude") if isinstance(data, dict) else None
    if isinstance(raw, list):
        return {str(item).replace("\\", "/") for item in raw if isinstance(item, str)}
    return set()


def _all_matches_allowlisted(root: Path, mode: str, path: str) -> bool:
    argv = ["git", "-C", str(root), "grep", "-i", "-I", "-h", "-E", PATTERN]
    if mode == "index":
        argv.insert(4, "--cached")
    argv.extend(["--", path])
    res = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if res.returncode != 0:
        return False
    lines = res.stdout.decode("utf-8", errors="replace").splitlines()
    return bool(lines) and all(any(m in line for m in ALLOWLIST_MARKERS) for line in lines)


def scan(root: Path) -> int:
    exclusions = load_exclusions(root)
    matched: set[str] = set()
    for mode in ("index", "worktree"):
        argv = ["git", "-C", str(root), "grep", "-i", "-I", "-l", "-z", "-E", PATTERN, "--", "."]
        if mode == "index":
            argv.insert(4, "--cached")
        result = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        if result.returncode == 1:
            continue
        if result.returncode != 0:
            print("ERROR secret scan could not complete; failing closed", file=sys.stderr)
            return 2
        for raw_path in result.stdout.split(b"\x00"):
            if not raw_path:
                continue
            path = os.fsdecode(raw_path)
            if path.replace("\\", "/") in exclusions:
                continue
            if _all_matches_allowlisted(root, mode, path):
                continue
            matched.add(REDACT_PATH.sub("[REDACTED]", path))
    for path in sorted(matched):
        print(f"ERROR credential-shaped content in tracked file: {json.dumps(path)}")
    if matched:
        print("ERROR secret scan failed; matched content deliberately redacted", file=sys.stderr)
        return 1
    print("secret scan: no tracked-file matches")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    sys.exit(scan(args.root.resolve()))
