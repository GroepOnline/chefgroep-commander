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

CASE_SENSITIVE_PATTERN = (
    r"((AKIA|ASIA)[0-9A-Z]{16}"
    r"|AIza[0-9A-Za-z_-]{30,}"
    r"|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})"
)

CASE_INSENSITIVE_PATTERN = (
    r"(-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----"
    r"|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}"
    r"|gh[pousr]_[A-Za-z0-9]{30,}"
    r"|github_pat_[A-Za-z0-9_]{40,}"
    r"|xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|sk-[A-Za-z0-9_-]{16,}"
    r"|sk_(live|test)_[A-Za-z0-9]{16,}"
    r"|npm_[A-Za-z0-9]{36}"
    r"|glpat-[A-Za-z0-9_-]{20}"
    r"|Bearer[[:space:]]+[A-Za-z0-9._-]{20,})"
)

SCAN_SPECS: tuple[tuple[str, bool], ...] = (
    (CASE_SENSITIVE_PATTERN, False),
    (CASE_INSENSITIVE_PATTERN, True),
)

TOKEN_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(CASE_SENSITIVE_PATTERN),
    re.compile(CASE_INSENSITIVE_PATTERN.replace("[[:space:]]", r"\s"), re.IGNORECASE),
)

REDACT_PATH = re.compile(
    r"sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}"
    r"|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}"
    r"|tskey-(?:api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}"
    r"|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}"
    r"|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    r"|Bearer\s+[A-Za-z0-9._-]{20,}|BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?",
    re.IGNORECASE,
)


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


def _grep_argv(root: Path, mode: str, pattern: str, ignore_case: bool, *extra: str) -> list[str]:
    argv = ["git", "-C", str(root), "grep", "-i"] if ignore_case else ["git", "-C", str(root), "grep"]
    if mode == "index":
        argv.append("--cached")
    argv.extend(["-I", *extra, "-E", pattern])
    return argv


def _token_pinned(line: str, token: str) -> bool:
    return bool(re.search(rf"(?:allowlist secret|gitleaks:allow):{re.escape(token)}(?=$|\s)", line))


def _line_tokens_allowlisted(line: str) -> bool:
    tokens = [match.group(0) for regex in TOKEN_PATTERNS for match in regex.finditer(line)]
    return bool(tokens) and all(_token_pinned(line, token) for token in tokens)


def _all_matches_allowlisted(root: Path, mode: str, path: str) -> bool:
    matched_lines: list[str] = []
    for pattern, ignore_case in SCAN_SPECS:
        argv = _grep_argv(root, mode, pattern, ignore_case, "-h")
        argv.extend(["--", f":(literal){path}"])
        res = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        if res.returncode == 1:
            continue
        if res.returncode != 0:
            return False
        matched_lines.extend(res.stdout.decode("utf-8", errors="replace").splitlines())
    return bool(matched_lines) and all(_line_tokens_allowlisted(line) for line in matched_lines)


def scan(root: Path) -> int:
    exclusions = load_exclusions(root)
    matched: set[str] = set()
    for mode in ("index", "worktree"):
        candidate_paths: set[str] = set()
        for pattern, ignore_case in SCAN_SPECS:
            argv = _grep_argv(root, mode, pattern, ignore_case, "-l", "-z")
            argv.extend(["--", "."])
            result = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
            if result.returncode == 1:
                continue
            if result.returncode != 0:
                print("ERROR secret scan could not complete; failing closed", file=sys.stderr)
                return 2
            for raw_path in result.stdout.split(b"\x00"):
                if raw_path:
                    candidate_paths.add(os.fsdecode(raw_path))
        for path in candidate_paths:
            if path in exclusions:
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
