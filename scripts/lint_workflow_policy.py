#!/usr/bin/env python3
"""Static GitHub Actions workflow security policy linter (stdlib-only).

Enforces two security invariants across .github/workflows/*.{yml,yaml}:
1. No job-level `secrets.*` bindings in `env:` on jobs that contain checkout
   (`actions/checkout`) or test steps.
2. No `continue-on-error: true` (job-level or step-level) on designated
   security gate workflows.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]

DEFAULT_SECURITY_GATE_WORKFLOWS = frozenset({
    "audit-mcp-ingress.yml",
    "cloudflare-access-audit.yml",
    "cloudflare-workers-drift.yml",
    "codeql.yml",
    "dependency-review.yml",
    "reusable-secret-contract.yml",
    "reusable-staged-gates.yml",
    "secret-contract-preflight.yml",
    "verify-githooks-kit.yml",
})

SECRETS_EXPR_RE = re.compile(
    r"(?:"
    r"(?<![.\-])\bsecrets(?:\.[A-Za-z_][A-Za-z0-9_]*|\s*\[)"
    r"|\btojson\s*\(\s*secrets(?![-])\b"
    r")",
    re.IGNORECASE,
)
BARE_SECRETS_RE = re.compile(r"(?<![.\-])\bsecrets(?![-])\b", re.IGNORECASE)
CHECKOUT_RE = re.compile(r"\buses:\s*['\"]?actions/checkout@", re.IGNORECASE)
TEST_STEP_RE = re.compile(
    r"(?:"
    r"\bpytest\b|"
    r"\bunittest\b|"
    r"\bnode\s+--test\b|"
    r"\bnpm\s+(?:run\s+)?(?:test|verify|ci-local)\b|"
    r"\bscripts/ci(?:-local)?\.sh\b|"
    r"\bscripts/verify-(?:static|network|lane)\.sh\b|"
    r"\bscripts/run_unittests\.py\b|"
    r"\btests/test_[A-Za-z0-9_]+\.(?:py|sh|mjs)\b|"
    r"\bvitest\b|"
    r"\bplaywright\s+test\b"
    r")"
)
CONTINUE_ON_ERROR_RE = re.compile(
    r"^\s*(?:-\s+)?['\"]?continue-on-error['\"]?\s*:\s*(?P<value>.+?)\s*$",
    re.IGNORECASE,
)
JOB_KEY_RE = re.compile(r"^(\s+)([A-Za-z0-9_-]+):\s*$")
INLINE_ENV_RE = re.compile(r"^env:\s*\{")
RUN_BLOCK_RE = re.compile(r"^(\s*(?:-\s+)?)['\"]?run['\"]?:\s*[|>][+-]?\d*\s*$")


def _is_disallowed_continue_on_error(cleaned: str) -> bool:
    """Return True if continue-on-error is true (any case) or a non-false expression."""
    match = CONTINUE_ON_ERROR_RE.match(cleaned)
    if not match:
        return False
    raw_value = match.group("value").strip()
    unquoted = raw_value.strip("'\"").strip()
    if unquoted.lower() == "true":
        return True
    if "${{" in raw_value:
        expr_inner = re.sub(r"^\$\{\{\s*|\s*\}\}$", "", unquoted).strip().lower()
        return expr_inner != "false"
    return False


def _scan_actions_expression(text: str, start: int) -> tuple[str, int]:
    """Scan one ${{ ... }} body from `start`, returning (unquoted_body, next_pos)."""
    chars: list[str] = []
    in_single = False
    idx = start
    length = len(text)
    while idx < length:
        ch = text[idx]
        if ch == "'":
            if in_single and idx + 1 < length and text[idx + 1] == "'":
                idx += 2
                continue
            in_single = not in_single
            idx += 1
            continue
        if not in_single and ch == "}" and idx + 1 < length and text[idx + 1] == "}":
            return "".join(chars), idx + 2
        if not in_single:
            chars.append(ch)
        idx += 1
    return "".join(chars), length


def _has_secrets_expr(text: str) -> bool:
    """Return True if text references the GitHub Actions `secrets` context."""
    pos = 0
    while pos < len(text):
        start = text.find("${{", pos)
        if start < 0:
            return False
        expr_body, pos = _scan_actions_expression(text, start + 3)
        if SECRETS_EXPR_RE.search(expr_body) or BARE_SECRETS_RE.search(expr_body):
            return True
    return False


def _split_flow_entries(body: str) -> list[str]:
    """Split a YAML flow mapping body on top-level commas."""
    entries: list[str] = []
    start = 0
    in_single = False
    in_double = False
    skip_next = False
    depth = 0
    for idx, ch in enumerate(body):
        if skip_next:
            skip_next = False
            continue
        if ch == "'" and not in_double:
            if in_single and idx + 1 < len(body) and body[idx + 1] == "'":
                skip_next = True
            elif in_single:
                in_single = False
            elif idx == 0 or body[idx - 1] in " \t:,[{=(-":
                in_single = True
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch in "({[":
                depth += 1
            elif ch in ")}]" and depth > 0:
                depth -= 1
            elif ch == "," and depth == 0:
                entries.append(body[start:idx])
                start = idx + 1
    entries.append(body[start:])
    return entries


def _extract_inline_env_binding_keys(cleaned: str) -> list[str]:
    """Extract env key names bound to secrets in a flow-style `env: { ... }` line."""
    brace_idx = cleaned.find("{")
    if brace_idx < 0:
        return []
    body = cleaned[brace_idx + 1 :]
    if "}" in body:
        body = body.rsplit("}", 1)[0]
    keys: list[str] = []
    current_key = "env"
    for part in _split_flow_entries(body):
        if ":" in part:
            candidate = part.split(":", 1)[0].strip().strip("'\"")
            if candidate:
                current_key = candidate
        if _has_secrets_expr(part) and current_key not in keys:
            keys.append(current_key)
    if not keys and _has_secrets_expr(cleaned):
        keys.append("env")
    return keys


def _strip_comment(line: str) -> str:
    """Strip trailing YAML comments outside quotes (best-effort)."""
    in_single = False
    in_double = False
    skip_next = False
    for idx, ch in enumerate(line):
        if skip_next:
            skip_next = False
            continue
        if ch == "'" and not in_double:
            if in_single and idx + 1 < len(line) and line[idx + 1] == "'":
                skip_next = True
            elif in_single:
                in_single = False
            elif idx == 0 or line[idx - 1] in " \t:,[{=(-":
                in_single = True
        elif ch == '"' and not in_single:
            if in_double or idx == 0 or line[idx - 1] in " \t:,[{=(-":
                in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or line[idx - 1].isspace():
                return line[:idx]
    return line


def _indent_of(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _parse_jobs(lines: list[str]) -> list[dict[str, object]]:
    """Extract top-level jobs with their line ranges."""
    jobs_start = -1
    for idx, raw in enumerate(lines):
        cleaned = _strip_comment(raw).rstrip()
        if cleaned == "jobs:":
            jobs_start = idx + 1
            break
    if jobs_start < 0:
        return []

    jobs: list[dict[str, object]] = []
    current: dict[str, object] | None = None
    job_indent: int | None = None
    for idx in range(jobs_start, len(lines)):
        raw = lines[idx]
        cleaned = _strip_comment(raw).rstrip()
        if not cleaned.strip():
            continue
        indent = _indent_of(raw)
        if indent == 0:
            break
        match = JOB_KEY_RE.match(cleaned)
        if match:
            candidate_indent = len(match.group(1))
            if job_indent is None:
                job_indent = candidate_indent
            if candidate_indent == job_indent:
                if current is not None:
                    current["end"] = idx
                    jobs.append(current)
                current = {"name": match.group(2), "start": idx + 1, "end": len(lines)}
    if current is not None:
        jobs.append(current)
    return jobs


def _lint_job(
    workflow_name: str,
    job_name: str,
    lines: list[str],
    start: int,
    end: int,
    is_security_gate: bool,
) -> list[dict[str, object]]:
    findings: list[dict[str, object]] = []
    job_env_bindings: list[tuple[int, str]] = []
    has_checkout_or_test = False

    section = ""
    section_indent = 0
    prop_indent: int | None = None
    run_block_indent: int | None = None
    for idx in range(start, end):
        raw = lines[idx]
        cleaned = _strip_comment(raw).rstrip()
        stripped = cleaned.strip()
        if not stripped:
            continue
        indent = _indent_of(raw)
        if prop_indent is None:
            prop_indent = indent

        if run_block_indent is not None and indent <= run_block_indent:
            run_block_indent = None
        if run_block_indent is not None:
            if section == "steps" and (CHECKOUT_RE.search(cleaned) or TEST_STEP_RE.search(cleaned)):
                has_checkout_or_test = True
            continue

        if is_security_gate and _is_disallowed_continue_on_error(cleaned):
            in_steps = section == "steps" and (indent > prop_indent or stripped.startswith("- "))
            scope = "step" if in_steps else "job"
            findings.append({
                "rule": "no-continue-on-error-security-gate",
                "workflow": workflow_name,
                "job": job_name,
                "line": idx + 1,
                "message": (
                    f"{workflow_name}:{idx + 1} ({job_name}): "
                    f"{scope}-level `continue-on-error` is forbidden on security gate workflows."
                ),
            })

        if indent == prop_indent:
            if stripped == "env:" or INLINE_ENV_RE.match(stripped):
                section = "job-env"
                section_indent = indent
                if stripped != "env:":
                    for key in _extract_inline_env_binding_keys(cleaned):
                        job_env_bindings.append((idx + 1, key))
            elif stripped == "steps:":
                section = "steps"
                section_indent = indent
            elif section == "steps" and (stripped.startswith("- ") or stripped == "-"):
                if CHECKOUT_RE.search(cleaned) or TEST_STEP_RE.search(cleaned):
                    has_checkout_or_test = True
                run_match = RUN_BLOCK_RE.match(cleaned)
                if run_match:
                    run_block_indent = len(run_match.group(1))
            else:
                section = ""
            continue

        if section == "job-env" and indent > section_indent:
            if _has_secrets_expr(cleaned):
                key = stripped.split(":", 1)[0].strip().strip("'\"")
                job_env_bindings.append((idx + 1, key))
        elif section == "steps" and indent > section_indent:
            if CHECKOUT_RE.search(cleaned) or TEST_STEP_RE.search(cleaned):
                has_checkout_or_test = True
            run_match = RUN_BLOCK_RE.match(cleaned)
            if run_match:
                run_block_indent = len(run_match.group(1))

    if job_env_bindings and has_checkout_or_test:
        for line_no, env_key in job_env_bindings:
            findings.append({
                "rule": "no-job-level-secrets-with-checkout-or-test",
                "workflow": workflow_name,
                "job": job_name,
                "line": line_no,
                "message": (
                    f"{workflow_name}:{line_no} ({job_name}): "
                    f"job-level secret binding `{env_key}` is forbidden on jobs containing checkout or test steps; "
                    "scope secrets to the specific step that requires them."
                ),
            })
    return findings


def lint_workflow_text(
    workflow_name: str,
    text: str,
    security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS,
) -> list[dict[str, object]]:
    lines = text.splitlines()
    is_security_gate = workflow_name in security_gates
    findings: list[dict[str, object]] = []
    for job in _parse_jobs(lines):
        findings.extend(
            _lint_job(
                workflow_name=workflow_name,
                job_name=str(job["name"]),
                lines=lines,
                start=int(job["start"]),  # type: ignore[arg-type]
                end=int(job["end"]),  # type: ignore[arg-type]
                is_security_gate=is_security_gate,
            )
        )
    return findings


def lint_workflow_file(
    path: Path,
    security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS,
) -> list[dict[str, object]]:
    return lint_workflow_text(
        path.name,
        path.read_text(encoding="utf-8"),
        security_gates=security_gates,
    )


def _resolve_git_root(workflows_dir: Path) -> Path:
    probe = workflows_dir.resolve()
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    out = subprocess.check_output(
        ["git", "-C", str(probe), "rev-parse", "--show-toplevel"],
        stderr=subprocess.PIPE,
    )
    return Path(out.decode("utf-8").strip()).resolve()


def _iter_staged_workflow_entries(repo_root: Path, rel_dir: str) -> list[tuple[str, str]]:
    raw = subprocess.check_output(
        ["git", "-C", str(repo_root), "-c", "core.quotePath=false", "ls-files", "-s", "-z", "--", rel_dir],
        stderr=subprocess.PIPE,
    )
    target_parent = PurePosixPath(rel_dir)
    selected: dict[str, tuple[int, str]] = {}
    for entry in raw.decode("utf-8", errors="surrogateescape").split("\0"):
        if not entry or "\t" not in entry:
            continue
        meta, rel_path = entry.split("\t", 1)
        parts = meta.split()
        if len(parts) != 3:
            continue
        mode, oid, stage_str = parts
        if not mode.startswith("100"):
            continue
        posix_path = PurePosixPath(rel_path)
        if posix_path.parent != target_parent or posix_path.suffix not in {".yml", ".yaml"}:
            continue
        stage = int(stage_str)
        prev = selected.get(rel_path)
        if prev is None or stage == 0 or (prev[0] != 0 and stage > prev[0]):
            selected[rel_path] = (stage, oid)
    return [(rel_path, selected[rel_path][1]) for rel_path in sorted(selected)]


def lint_staged_workflows(
    workflows_dir: Path,
    security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS,
) -> list[dict[str, object]]:
    repo_root = _resolve_git_root(workflows_dir)
    rel_dir = workflows_dir.resolve().relative_to(repo_root).as_posix()
    entries = _iter_staged_workflow_entries(repo_root, rel_dir)
    findings: list[dict[str, object]] = []
    for rel_path, oid in entries:
        blob = subprocess.check_output(
            ["git", "-C", str(repo_root), "cat-file", "blob", oid],
            stderr=subprocess.PIPE,
        )
        text = blob.decode("utf-8")
        findings.extend(
            lint_workflow_text(
                PurePosixPath(rel_path).name,
                text,
                security_gates=security_gates,
            )
        )
    return findings


def lint_workflows_dir(
    workflows_dir: Path,
    security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS,
) -> list[dict[str, object]]:
    if not workflows_dir.is_dir():
        raise FileNotFoundError(f"Workflows directory not found: {workflows_dir}")
    files = sorted(
        p for p in workflows_dir.iterdir()
        if p.is_file() and p.suffix in {".yml", ".yaml"}
    )
    findings: list[dict[str, object]] = []
    for path in files:
        findings.extend(lint_workflow_file(path, security_gates=security_gates))
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--workflows-dir",
        type=Path,
        default=None,
        help="Directory containing GitHub Actions workflow files",
    )
    parser.add_argument(
        "--staged",
        action="store_true",
        help="Lint workflow blobs from the Git index (honors GIT_INDEX_FILE) instead of worktree files",
    )
    parser.add_argument(
        "--security-gate",
        action="append",
        default=[],
        help="Additional workflow filename to treat as a designated security gate",
    )
    parser.add_argument(
        "--report-only",
        action="store_true",
        help="Report policy violations as warnings without failing the exit code",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit findings as JSON on stdout",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Explicit check mode (default behavior; accepted for parity with repo validators)",
    )
    args = parser.parse_args(argv)

    security_gates = DEFAULT_SECURITY_GATE_WORKFLOWS | frozenset(args.security_gate)
    use_staged = args.staged or (args.workflows_dir is None and bool(os.environ.get("GIT_INDEX_FILE")))
    workflows_dir = args.workflows_dir if args.workflows_dir is not None else ROOT / ".github" / "workflows"
    if use_staged:
        findings = lint_staged_workflows(workflows_dir, security_gates=security_gates)
    else:
        findings = lint_workflows_dir(workflows_dir, security_gates=security_gates)

    if args.json:
        print(json.dumps({"ok": len(findings) == 0, "report_only": args.report_only, "findings": findings}, indent=2))
    elif findings:
        level = "warning" if args.report_only else "error"
        for item in findings:
            print(f"::{level} title=Workflow policy violation::{item['message']}", file=sys.stderr)
        mode = "report-only" if args.report_only else "enforcing"
        print(
            f"workflow-policy ({mode}): {len(findings)} violation(s) found in {workflows_dir}",
            file=sys.stderr,
        )
    else:
        print(f"workflow-policy: OK ({workflows_dir})")

    if findings and not args.report_only:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
