#!/usr/bin/env python3
"""Fail closed on sensitive tracked filenames or credential-shaped content.

Shared .githooks kit v2.2.0: aligns sensitive-file detection, 12-family
credential tokens (with sk-/sk_ boundaries), Bearer tokens, generic env secret
assignments, credentialed URLs, placeholder/loopback exclusions, and per-token
test-path allowlist pinning with scan-staged-secrets.sh and @groeponline/staged-gates.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

SENSITIVE_ALLOW_RE = re.compile(r"\.(?:example|sample|template)$", re.IGNORECASE)
SENSITIVE_FILE_RE = re.compile(
    r"(?:^|/)(?:\.env(?:\..+)?|\.dev\.vars|secrets\.env|id_rsa|id_ed25519)$"
    r"|(?:^|/)\.cursor/mcp\.env$"
    r"|\.(?:pem|key)$",
    re.IGNORECASE,
)

TEST_PATH_RE = re.compile(
    r"(?:^|/)(?:tests|__tests__|fixtures|mocks)/|\.(?:test|spec)\.[^/]+$|(?:^|/)test_[^/]+$"
)

CASE_SENSITIVE_PATTERN = (
    r"((AKIA|ASIA)[0-9A-Z]{16}"
    r"|AIza[0-9A-Za-z_-]{30,}"
    r"|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})"
)

CASE_INSENSITIVE_GREP_PATTERN = (
    r"(-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----"
    r"|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}"
    r"|gh[pousr]_[A-Za-z0-9]{30,}"
    r"|(^|[^A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{22,}"
    r"|xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}"
    r"|(^|[^A-Za-z0-9_-])sk_(live|test)_[A-Za-z0-9]{16,}"
    r"|npm_[A-Za-z0-9]{36}"
    r"|glpat-[A-Za-z0-9_-]{20}"
    r"|Bearer[[:space:]]+[A-Za-z0-9._-]{20,})"
)

ENV_ASSIGN_GREP_PATTERN = (
    r"^[[:space:]]*(export[[:space:]]+)?"
    r"([A-Za-z][A-Za-z0-9_]*_)?"
    r"(SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|PASSWORD|PASSWD|CREDENTIAL)"
    r"(_[A-Za-z0-9_]+)?[[:space:]]*="
)

CRED_URL_GREP_PATTERN = r"""://[^/[:space:]:@]+:[^[:space:]@]{4,}@[^[:space:]/?#'"<>`]+"""

SCAN_SPECS: tuple[tuple[str, bool], ...] = (
    (CASE_SENSITIVE_PATTERN, False),
    (CASE_INSENSITIVE_GREP_PATTERN, True),
    (ENV_ASSIGN_GREP_PATTERN, True),
    (CRED_URL_GREP_PATTERN, True),
)

TOKEN_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(CASE_SENSITIVE_PATTERN),
    re.compile(
        r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----"
        r"|tskey-(?:api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}"
        r"|gh[pousr]_[A-Za-z0-9]{30,}"
        r"|(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{22,}"
        r"|xox[abprs]-[A-Za-z0-9-]{10,}"
        r"|(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}"
        r"|(?<![A-Za-z0-9_-])sk_(?:live|test)_[A-Za-z0-9]{16,}"
        r"|npm_[A-Za-z0-9]{36}"
        r"|glpat-[A-Za-z0-9_-]{20}"
        r"|Bearer\s+[A-Za-z0-9._-]{20,}",
        re.IGNORECASE,
    ),
)

ENV_ASSIGN_RE = re.compile(
    r"^[ \t]*(?:export[ \t]+)?"
    r"(?![A-Za-z0-9_]*_(?:ENV|FILE|PATH|DIR|RELAY|REF|REFS|NAME|HEADER|COUNT|LIMIT|TTL|TIMEOUT|IDX|STEP)\b)"
    r"(?:[A-Za-z][A-Za-z0-9_]*_)?"
    r"(?:SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|PASSWORD|PASSWD|CREDENTIAL)"
    r"(?:_[A-Za-z0-9_]+)?[ \t]*=[ \t]*"
    r"""(?:"([^"]{16,})"|'([^']{16,})'|([^\s'"#()[\],][^\s'"()[\],]{15,}))"""
    r"[ \t]*(?:#.*)?$",
    re.IGNORECASE,
)

CRED_URL_RE = re.compile(
    r"(?<![A-Za-z0-9_])"
    r"((?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps)://"
    r"""[^/\s:@]+:([^\s@]{4,})@([^\s/?#'"<>`]+))""",
    re.IGNORECASE,
)

PLACEHOLDER_RE = re.compile(
    r"^(?:<[^>]+>|\$\(.+\)|\$\{.+\}|\$[A-Za-z_][A-Za-z0-9_]*(?:/\S+)?|\$\{[A-Za-z_][A-Za-z0-9_]*\}/\S+|%[sd]"
    r"|x{4,}|0{4,}|1{4,}|a{4,}"
    r"|pass|password|passwd|secret|fixture"
    r"|replace[-_]?me|change[-_]?me|not[-_]?a[-_]?secret"
    r"|(?:your|example|sample|dummy|fake|placeholder|redacted|test)"
    r"(?:[-_](?:api|key|token|secret|value|pass|password|passwd|credential"
    r"|placeholder|example|sample|dummy|fake|test|here|me))*)$",
    re.IGNORECASE,
)

IPV6_HOST_RE = re.compile(r"^(\[[0-9A-Fa-f:]+\])(?::[0-9]+)?$")
SIMPLE_HOST_RE = re.compile(r"^([^:]+)(?::[0-9]+)?$")
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "[::1]"})

REDACT_PATH = re.compile(
    r"sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}"
    r"|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,}"
    r"|tskey-(?:api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}"
    r"|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}"
    r"|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}"
    r"|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    r"|Bearer\s+[A-Za-z0-9._-]{20,}|BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?",
    re.IGNORECASE,
)


def is_sensitive_filename(rel_path: str) -> bool:
    normalized = rel_path.replace("\\", "/")
    if SENSITIVE_ALLOW_RE.search(normalized):
        return False
    return bool(SENSITIVE_FILE_RE.search(normalized))


def is_test_path(rel_path: str) -> bool:
    return bool(TEST_PATH_RE.search(rel_path.replace("\\", "/")))


def is_placeholder_value(val: str) -> bool:
    cleaned = val.strip()
    if not cleaned:
        return True
    if len(cleaned) >= 8 and len(set(cleaned)) == 1:
        return True
    return bool(PLACEHOLDER_RE.match(cleaned))


def is_loopback_host(host_port: str) -> bool:
    v6_match = IPV6_HOST_RE.match(host_port)
    if v6_match:
        host = v6_match.group(1)
    else:
        simple_match = SIMPLE_HOST_RE.match(host_port)
        host = simple_match.group(1) if simple_match else host_port
    return host.lower() in LOOPBACK_HOSTS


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
    argv = ["git", "-C", str(root), "-c", "core.quotePath=false", "grep"]
    if ignore_case:
        argv.append("-i")
    if mode == "index":
        argv.append("--cached")
    argv.extend(["-I", *extra, "-E", pattern])
    return argv


def _value_pinned(line: str, value: str) -> bool:
    return bool(re.search(rf"(?:allowlist secret|gitleaks:allow):{re.escape(value)}(?=$|\s)", line))


def _line_has_unexempt_finding(rel_path: str, line: str) -> bool:
    eligible = is_test_path(rel_path)
    for regex in TOKEN_PATTERNS:
        for match in regex.finditer(line):
            found = match.group(0)
            if not (eligible and _value_pinned(line, found)):
                return True

    env_match = ENV_ASSIGN_RE.match(line)
    if env_match:
        env_val = env_match.group(1) or env_match.group(2) or env_match.group(3) or ""
        if env_val and not is_placeholder_value(env_val):
            if not (eligible and _value_pinned(line, env_val)):
                return True

    for url_match in CRED_URL_RE.finditer(line):
        url_full = url_match.group(1)
        url_cred = url_match.group(2)
        url_host = url_match.group(3)
        if is_placeholder_value(url_cred) or is_loopback_host(url_host):
            continue
        if eligible and (_value_pinned(line, url_cred) or _value_pinned(line, url_full)):
            continue
        return True

    return False


def _file_has_unexempt_finding(root: Path, mode: str, rel_path: str) -> bool:
    for pattern, ignore_case in SCAN_SPECS:
        argv = _grep_argv(root, mode, pattern, ignore_case, "-h")
        argv.extend(["--", f":(literal){rel_path}"])
        res = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        if res.returncode == 1:
            continue
        if res.returncode != 0:
            return True
        for line in res.stdout.decode("utf-8", errors="replace").splitlines():
            if _line_has_unexempt_finding(rel_path, line):
                return True
    return False


def _find_flagged_filenames(root: Path, exclusions: set[str]) -> list[str] | None:
    res = subprocess.run(
        ["git", "-C", str(root), "-c", "core.quotePath=false", "ls-files", "-z"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if res.returncode != 0:
        return None
    flagged: list[str] = []
    for raw_path in res.stdout.split(b"\x00"):
        if not raw_path:
            continue
        rel_path = os.fsdecode(raw_path).replace("\\", "/")
        if rel_path in exclusions:
            continue
        if is_sensitive_filename(rel_path):
            flagged.append(REDACT_PATH.sub("[REDACTED]", rel_path))
    return sorted(set(flagged))


def scan(root: Path) -> int:
    exclusions = load_exclusions(root)
    blocked_files = _find_flagged_filenames(root, exclusions)
    if blocked_files is None:
        print("ERROR file scan could not complete; failing closed", file=sys.stderr)
        return 2

    matched_paths: set[str] = set()
    for mode in ("index", "worktree"):
        candidate_paths: set[str] = set()
        for pattern, ignore_case in SCAN_SPECS:
            argv = _grep_argv(root, mode, pattern, ignore_case, "-l", "-z")
            argv.extend(["--", "."])
            result = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
            if result.returncode == 1:
                continue
            if result.returncode != 0:
                print("ERROR content scan could not complete; failing closed", file=sys.stderr)
                return 2
            for raw_path in result.stdout.split(b"\x00"):
                if raw_path:
                    candidate_paths.add(os.fsdecode(raw_path))
        for rel_path in candidate_paths:
            if rel_path in exclusions:
                continue
            if _file_has_unexempt_finding(root, mode, rel_path):
                matched_paths.add(REDACT_PATH.sub("[REDACTED]", rel_path))

    for blocked in blocked_files:
        print(f"ERROR blocked tracked filename: {json.dumps(blocked)}")
    for rel_path in sorted(matched_paths):
        print(f"ERROR credential-shaped content in tracked file: {json.dumps(rel_path)}")
    if blocked_files or matched_paths:
        print("ERROR scan failed; matched content deliberately redacted", file=sys.stderr)
        return 1
    print("secret scan: no tracked-file matches")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    sys.exit(scan(args.root.resolve()))
