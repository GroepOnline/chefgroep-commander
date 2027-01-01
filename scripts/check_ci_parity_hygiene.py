#!/usr/bin/env python3
"""Local CI/CD parity hygiene preflight scanner (zero external dependencies).

Scans tracked or staged Git files for recurring GroepOnline CI, Datadog,
CodeQL, Graphify, Dependabot, and zizmor blockers before pushing:
  - workflow-curl-secret-header: curl -H/--header with secrets or token vars
  - git-cli-token-leak: git -c passing http.extraHeader/AUTHORIZATION/tokens
  - shell-dynamic-exec: bash -c "$..." or sh -c "$..." (CWE-78)
  - shell-double-quoted-trap: double-quoted trap "..." (must be single-quoted)
  - python-silent-except: AST silent except ...: pass in scripts/ & tools/
  - package-json-exact-override: exact semver pins in package.json overrides
  - workflow-unsound-ternary: zizmor unsound ${{ ... && 0/false/'' || ... }}
"""
from __future__ import annotations

import argparse
import ast
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

HEADER_VAR_REF_RE = re.compile(
    r"\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}"
    r"|\$\{?[A-Za-z0-9_]*(?:TOKEN|SECRET)[A-Za-z0-9_]*\}?",
    re.IGNORECASE,
)
CURL_CMD_RE = re.compile(r"(?:^|[;&|(\s])curl(?:\s|$)")
CURL_HEADER_ARG_RE = re.compile(
    r"""(?:^|\s)(?:-H|--header)(?:=|\s+)(?:"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+))"""
)
GIT_CONFIG_FLAG_RE = re.compile(
    r"(?:^|[;&|(\s])git(?:\s+(?:-[A-Za-z]\s+\S+|--[a-z-]+=\S+))*\s+-c\s+",
    re.IGNORECASE,
)
GIT_AUTH_CFG_RE = re.compile(
    r"http\.[^\s\"']*extraheader"
    r"|authorization"
    r"|\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}"
    r"|\$\{?[A-Za-z0-9_]*(?:TOKEN|SECRET)[A-Za-z0-9_]*\}?",
    re.IGNORECASE,
)
SHELL_DYNAMIC_EXEC_RE = re.compile(
    r'(?:^|[;&|(\s])(?:ba)?sh\s+(?:-[A-Za-z]+\s+)*-[A-Za-z]*c\s+"\$'
)
DOUBLE_QUOTED_TRAP_RE = re.compile(r'(?:^|[;&|(\s])trap\s+"')
EXACT_SEMVER_RE = re.compile(
    r"^\s*=?\s*v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\s*$"
)
UNSOUND_TERNARY_RE = re.compile(
    r"\$\{\{[^}]*&&\s*(?:0|false|'')\s*\|\|",
    re.IGNORECASE,
)
INTENTIONAL_SILENT_MARKER = "# intentional-silent-except"


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    rule: str
    message: str

    def format(self) -> str:
        return f"{self.path}:{self.line}: [{self.rule}] {self.message}"


def _run_git(root: Path, *args: str, stdin: bytes | None = None) -> bytes:
    cmd = ["git", "-C", str(root), "-c", "core.quotePath=false", *args]
    return subprocess.check_output(cmd, input=stdin, stderr=subprocess.PIPE)


def resolve_repo_root(explicit_root: str | None) -> Path:
    if explicit_root:
        return Path(explicit_root).resolve()
    out = subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"],
        stderr=subprocess.PIPE,
    )
    return Path(out.decode("utf-8").strip()).resolve()


def _normalize_relpath(raw: str) -> str:
    return raw.replace("\\", "/").removeprefix("./").rstrip("/")


def load_hygiene_exclusions(root: Path, mode: str = "tracked") -> frozenset[str]:
    raw_bytes: bytes | None = None
    if mode == "staged":
        try:
            raw_bytes = _run_git(root, "show", "HEAD:.githooks/repo.json")
        except subprocess.CalledProcessError:
            raw_bytes = None
    if raw_bytes is None:
        cfg_path = root / ".githooks" / "repo.json"
        if cfg_path.is_file():
            try:
                raw_bytes = cfg_path.read_bytes()
            except OSError:
                return frozenset()
    if raw_bytes is None:
        return frozenset()
    try:
        data = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return frozenset()
    raw = data.get("hygiene_exclude") if isinstance(data, dict) else None
    if not isinstance(raw, list):
        return frozenset()
    return frozenset(
        norm
        for item in raw
        if isinstance(item, str)
        for norm in (_normalize_relpath(item),)
        if norm
    )


def is_excluded(path: str, excludes: frozenset[str]) -> bool:
    norm = _normalize_relpath(path)
    return any(norm == item or norm.startswith(f"{item}/") for item in excludes)


def list_tracked_files(root: Path) -> list[str]:
    raw = _run_git(root, "ls-files", "-z")
    return [os.fsdecode(item) for item in raw.split(b"\0") if item]


def list_staged_files(root: Path) -> list[str]:
    raw = _run_git(
        root,
        "diff",
        "--cached",
        "--no-renames",
        "--name-only",
        "-z",
        "--diff-filter=ACDMRT",
        "--",
    )
    return [os.fsdecode(item) for item in raw.split(b"\0") if item]


def _staged_blob_ids(root: Path, paths: list[str]) -> dict[str, str]:
    if not paths:
        return {}
    wanted = set(paths)
    result: dict[str, str] = {}
    raw = _run_git(root, "ls-files", "--stage", "-z")
    for entry in raw.split(b"\0"):
        if not entry:
            continue
        meta, sep, recorded = entry.partition(b"\t")
        if not sep:
            continue
        decoded = os.fsdecode(recorded)
        if decoded not in wanted:
            continue
        parts = meta.decode("ascii").split()
        if len(parts) == 3 and parts[2] == "0" and parts[0] in ("100644", "100755"):
            result[decoded] = parts[1]
    return result


def _use_index_blobs(mode: str) -> bool:
    return mode == "staged" or bool(os.environ.get("GIT_INDEX_FILE"))


def read_file_text(root: Path, path: str, mode: str, blob_ids: dict[str, str]) -> str | None:
    if _use_index_blobs(mode):
        oid = blob_ids.get(path)
        if not oid:
            return None
        try:
            data = _run_git(root, "cat-file", "-p", oid)
        except subprocess.CalledProcessError:
            return None
        return data.decode("utf-8", errors="replace")
    full = root / path
    if not full.is_file() or full.is_symlink():
        return None
    try:
        return full.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None


def _is_workflow_file(path: str) -> bool:
    norm = _normalize_relpath(path)
    return norm.startswith(".github/workflows/") and norm.endswith((".yml", ".yaml"))


def _is_githook_or_scripts_sh(path: str) -> bool:
    norm = _normalize_relpath(path)
    parts = PurePosixPath(norm).parts
    if len(parts) >= 2 and parts[0] == ".githooks" and not norm.endswith(".json"):
        return True
    return len(parts) == 2 and parts[0] == "scripts" and norm.endswith(".sh")


def _is_shell_script(path: str) -> bool:
    norm = _normalize_relpath(path)
    return _is_githook_or_scripts_sh(norm) or norm.endswith(".sh")


def _is_python_target(path: str) -> bool:
    norm = _normalize_relpath(path)
    parts = PurePosixPath(norm).parts
    if not parts or not norm.endswith(".py"):
        return False
    name = parts[-1]
    if name.startswith("test_") or name.endswith("_test.py") or "tests" in parts:
        return False
    if len(parts) == 2 and parts[0] == "scripts":
        return True
    return len(parts) >= 2 and parts[0] == "tools"


def _is_package_json(path: str) -> bool:
    parts = PurePosixPath(_normalize_relpath(path)).parts
    if not parts or parts[-1] != "package.json":
        return False
    return "node_modules" not in parts


def _logical_lines(text: str) -> list[tuple[int, str]]:
    """Join backslash-continued lines while preserving starting line numbers."""
    result: list[tuple[int, str]] = []
    raw_lines = text.splitlines()
    buf: list[str] = []
    start_line = 0
    for idx, raw in enumerate(raw_lines, start=1):
        stripped = raw.lstrip()
        if not buf and stripped.startswith("#"):
            continue
        if not buf:
            start_line = idx
        if raw.rstrip().endswith("\\"):
            buf.append(raw.rstrip()[:-1])
            continue
        buf.append(raw)
        result.append((start_line, " ".join(part.strip() for part in buf)))
        buf = []
    if buf:
        result.append((start_line, " ".join(part.strip() for part in buf)))
    return result


def check_workflow_curl_headers(path: str, text: str) -> list[Finding]:
    findings: list[Finding] = []
    for line_no, logical in _logical_lines(text):
        if not CURL_CMD_RE.search(logical):
            continue
        for match in CURL_HEADER_ARG_RE.finditer(logical):
            header_val = next((grp for grp in match.groups() if grp is not None), "")
            if HEADER_VAR_REF_RE.search(header_val):
                findings.append(
                    Finding(
                        path=path,
                        line=line_no,
                        rule="workflow-curl-secret-header",
                        message=(
                            "curl -H/--header exposes secret/token on CLI argv; "
                            "pass headers via `curl --config -` over stdin"
                        ),
                    )
                )
                break
    return findings


def check_git_cli_config_args(path: str, text: str) -> list[Finding]:
    findings: list[Finding] = []
    for line_no, logical in _logical_lines(text):
        match = GIT_CONFIG_FLAG_RE.search(logical)
        if not match:
            continue
        remainder = logical[match.end():]
        if GIT_AUTH_CFG_RE.search(remainder):
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    rule="git-cli-token-leak",
                    message=(
                        "git -c passes auth header or token on CLI argv; "
                        "use GIT_CONFIG_COUNT=1 / GIT_CONFIG_KEY_0 / GIT_CONFIG_VALUE_0"
                    ),
                )
            )
    return findings


def check_shell_rules(path: str, text: str) -> list[Finding]:
    findings: list[Finding] = []
    for line_no, raw in enumerate(text.splitlines(), start=1):
        stripped = raw.lstrip()
        if not stripped or stripped.startswith("#"):
            continue
        if SHELL_DYNAMIC_EXEC_RE.search(raw):
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    rule="shell-dynamic-exec",
                    message=(
                        "dynamic shell execution (`bash -c \"$...\"` / `sh -c \"$...\"`) "
                        "is forbidden (CWE-78); use direct array execution or an allowlist"
                    ),
                )
            )
        if DOUBLE_QUOTED_TRAP_RE.search(raw):
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    rule="shell-double-quoted-trap",
                    message="double-quoted `trap \"...\"` expands eagerly; use single-quoted `trap '...'`",
                )
            )
    return findings


def check_python_silent_except(path: str, text: str) -> list[Finding]:
    try:
        tree = ast.parse(text, filename=path)
    except SyntaxError as exc:
        line_no = exc.lineno if isinstance(exc.lineno, int) and not isinstance(exc.lineno, bool) else 1
        return [
            Finding(
                path=path,
                line=line_no,
                rule="python-syntax-error",
                message=f"unable to parse Python file: {exc.msg}",
            )
        ]
    lines = text.splitlines()
    findings: list[Finding] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.ExceptHandler):
            continue
        if len(node.body) != 1 or not isinstance(node.body[0], ast.Pass):
            continue
        start = node.lineno
        end = node.body[0].lineno
        window = lines[max(0, start - 1):end]
        if any(INTENTIONAL_SILENT_MARKER in line for line in window):
            continue
        findings.append(
            Finding(
                path=path,
                line=start,
                rule="python-silent-except",
                message=(
                    "silent `except ...: pass` block; handle/log explicitly or annotate "
                    f"with `{INTENTIONAL_SILENT_MARKER}`"
                ),
            )
        )
    return findings


def _find_json_key_line(lines: list[str], key: str, value: str) -> int:
    key_token = f'"{key}"'
    val_token = f'"{value}"'
    for idx, line in enumerate(lines, start=1):
        if key_token in line and val_token in line:
            return idx
    for idx, line in enumerate(lines, start=1):
        if key_token in line:
            return idx
    return 1


def _walk_overrides(
    path: str,
    mapping: dict[object, object],
    lines: list[str],
    prefix: tuple[str, ...],
    findings: list[Finding],
) -> None:
    for key, val in mapping.items():
        if not isinstance(key, str):
            continue
        key_path = (*prefix, key)
        if isinstance(val, dict):
            _walk_overrides(path, val, lines, key_path, findings)
            continue
        if isinstance(val, str) and EXACT_SEMVER_RE.match(val):
            dotted = ".".join(key_path)
            findings.append(
                Finding(
                    path=path,
                    line=_find_json_key_line(lines, key, val),
                    rule="package-json-exact-override",
                    message=(
                        f'exact version pin "{val}" in overrides.{dotted} deadlocks Dependabot; '
                        'use a range pin such as "^..." or ">=..."'
                    ),
                )
            )


def check_package_json_overrides(path: str, text: str) -> list[Finding]:
    try:
        data = json.loads(text)
    except ValueError:
        return []
    if not isinstance(data, dict):
        return []
    overrides = data.get("overrides")
    if not isinstance(overrides, dict):
        return []
    findings: list[Finding] = []
    _walk_overrides(path, overrides, text.splitlines(), (), findings)
    return findings


def check_workflow_unsound_ternary(path: str, text: str) -> list[Finding]:
    findings: list[Finding] = []
    for line_no, raw in enumerate(text.splitlines(), start=1):
        stripped = raw.lstrip()
        if not stripped or stripped.startswith("#"):
            continue
        if UNSOUND_TERNARY_RE.search(raw):
            findings.append(
                Finding(
                    path=path,
                    line=line_no,
                    rule="workflow-unsound-ternary",
                    message=(
                        "zizmor unsound-ternary: falsy true-branch (`0`, `false`, or `''`) "
                        "in `${{ ... && <falsy> || ... }}` always falls through to the `||` branch"
                    ),
                )
            )
    return findings


def scan_file(path: str, text: str) -> list[Finding]:
    findings: list[Finding] = []
    if _is_workflow_file(path):
        findings.extend(check_workflow_curl_headers(path, text))
        findings.extend(check_git_cli_config_args(path, text))
        findings.extend(check_workflow_unsound_ternary(path, text))
    elif _is_shell_script(path):
        findings.extend(check_git_cli_config_args(path, text))
    if _is_githook_or_scripts_sh(path):
        findings.extend(check_shell_rules(path, text))
    if _is_python_target(path):
        findings.extend(check_python_silent_except(path, text))
    if _is_package_json(path):
        findings.extend(check_package_json_overrides(path, text))
    return findings


def _is_relevant_path(path: str) -> bool:
    return (
        _is_workflow_file(path)
        or _is_shell_script(path)
        or _is_python_target(path)
        or _is_package_json(path)
    )


def run_scan(root: Path, mode: str) -> list[Finding]:
    excludes = load_hygiene_exclusions(root, mode)
    raw_paths = list_staged_files(root) if mode == "staged" else list_tracked_files(root)
    candidates = [
        path for path in raw_paths
        if _is_relevant_path(path) and not is_excluded(path, excludes)
    ]
    blob_ids = _staged_blob_ids(root, candidates) if _use_index_blobs(mode) else {}
    findings: list[Finding] = []
    for path in candidates:
        text = read_file_text(root, path, mode, blob_ids)
        if text is None:
            continue
        findings.extend(scan_file(path, text))
    return findings


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Local CI/CD parity hygiene preflight scanner.",
    )
    group = parser.add_mutually_exclusive_group()
    group.add_argument(
        "--tracked",
        action="store_true",
        help="Scan all tracked Git files (default).",
    )
    group.add_argument(
        "--staged",
        action="store_true",
        help="Scan staged Git blobs in the index.",
    )
    parser.add_argument(
        "--repo-root",
        default=None,
        help="Optional Git repository root (defaults to current Git top-level).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    mode = "staged" if args.staged else "tracked"
    try:
        root = resolve_repo_root(args.repo_root)
        findings = run_scan(root, mode)
    except (OSError, subprocess.CalledProcessError, ValueError) as exc:
        print(f"ci-parity-hygiene: error inspecting repository: {exc}", file=sys.stderr)
        return 2
    if findings:
        for finding in findings:
            print(finding.format(), file=sys.stderr)
        print(
            f"ci-parity-hygiene: {len(findings)} issue(s) found ({mode} mode).",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
