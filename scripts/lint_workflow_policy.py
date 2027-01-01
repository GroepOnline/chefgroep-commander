#!/usr/bin/env python3
"""Static GitHub Actions workflow security policy linter (stdlib-only).

Enforces four security invariants across .github/workflows/*.{yml,yaml}:
1. No job-level `secrets.*` bindings in `env:` on jobs that contain checkout
   (`actions/checkout`) or test steps.
2. No `continue-on-error: true` (job-level or step-level) on designated
   security gate workflows.
3. Secret-bearing `workflow_dispatch` jobs must bind a protected GitHub
   `environment:` (or pass `with.environment` to a reusable workflow).
4. Secret-bearing `workflow_dispatch` jobs must guard execution with a
   `refs/heads/main` check before `actions/checkout` (directly or via a
   `needs:` ancestor job).
"""
from __future__ import annotations

import argparse
import importlib.util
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
    "github-branch-rulesets-audit.yml",
    "githooks-kit-parity-audit.yml",
    "reusable-secret-contract.yml",
    "reusable-staged-gates.yml",
    "secret-contract-preflight.yml",
    "tailscale-fleet-status.yml",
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
GITHUB_TOKEN_REF_RE = re.compile(
    r"\bsecrets(?:\.GITHUB_TOKEN\b|\s*\[\s*['\"]GITHUB_TOKEN['\"]\s*\])",
    re.IGNORECASE,
)
CHECKOUT_RE = re.compile(r"\buses:\s*['\"]?actions/checkout@", re.IGNORECASE)
MAIN_REF_GUARD_RE = re.compile(r"refs/heads/main")
NON_DISPATCH_EVENT_RE = re.compile(
    r"github\.event_name\s*==\s*['\"](?:pull_request|pull_request_target|push|schedule|release)['\"]"
)
FORK_ONLY_REPO_RE = re.compile(
    r"github\.repository\s*!=\s*['\"]GroepOnline/chefgroep-os['\"]"
)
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
            elif idx == 0 or body[idx - 1].isspace() or body[idx - 1] in ":,[{(":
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


def _has_workflow_dispatch(lines: list[str]) -> bool:
    """Return True if the workflow declares a workflow_dispatch trigger."""
    in_on = False
    for raw in lines:
        cleaned = _strip_comment(raw).rstrip()
        stripped = cleaned.strip()
        if not stripped:
            continue
        indent = _indent_of(raw)
        if indent == 0:
            if re.match(r"^on:\s*workflow_dispatch\s*$", stripped):
                return True
            if stripped.startswith("on:") and "workflow_dispatch" in stripped:
                return True
            in_on = stripped == "on:"
            continue
        if in_on and re.match(r"^(?:-\s+)?workflow_dispatch(?::\s*.*)?$", stripped):
            return True
    return False


def _parse_inline_needs(value: str) -> list[str]:
    text = value.strip()
    if text.startswith("[") and text.endswith("]"):
        items = [part.strip().strip("'\"") for part in text[1:-1].split(",")]
        return [item for item in items if item]
    cleaned = text.strip("'\"")
    return [cleaned] if cleaned else []


def _parse_job_metadata(lines: list[str], start: int, end: int) -> dict[str, object]:
    """Extract dispatch-guard and environment metadata for a single job."""
    uses_reusable = False
    has_environment = False
    uses_credential_binding = False
    job_if = ""
    needs: list[str] = []
    first_checkout_line: int | None = None
    first_main_guard_line: int | None = None

    section = ""
    prop_indent: int | None = None
    for idx in range(start, end):
        raw = lines[idx]
        cleaned = _strip_comment(raw).rstrip()
        stripped = cleaned.strip()
        if not stripped:
            continue
        indent = _indent_of(raw)
        if prop_indent is None:
            prop_indent = indent

        without_gh_token = GITHUB_TOKEN_REF_RE.sub("", cleaned)
        if _has_secrets_expr(without_gh_token):
            uses_credential_binding = True

        if indent == prop_indent:
            if section == "steps" and (stripped.startswith("- ") or stripped == "-"):
                if first_checkout_line is None and CHECKOUT_RE.search(cleaned):
                    first_checkout_line = idx + 1
                if first_main_guard_line is None and MAIN_REF_GUARD_RE.search(cleaned):
                    first_main_guard_line = idx + 1
                continue
            section = ""
            if stripped.startswith("uses:"):
                uses_reusable = True
            elif stripped.startswith("environment:"):
                env_val = stripped.split(":", 1)[1].strip()
                if env_val:
                    has_environment = True
                else:
                    section = "environment"
            elif stripped.startswith("if:"):
                job_if = stripped.split(":", 1)[1].strip()
            elif stripped == "needs:":
                section = "needs"
            elif stripped.startswith("needs:"):
                needs.extend(_parse_inline_needs(stripped.split(":", 1)[1]))
            elif stripped == "with:":
                section = "with"
            elif stripped == "steps:":
                section = "steps"
            continue

        if (
            section in ("environment", "with")
            and indent == prop_indent + 2
            and stripped.startswith(
                "name:" if section == "environment" else "environment:"
            )
            and stripped.split(":", 1)[1].strip()
        ):
            has_environment = True
        elif section == "needs" and indent > prop_indent and stripped.startswith("- "):
            item = stripped[2:].strip().strip("'\"")
            if item:
                needs.append(item)
        elif section == "steps" and indent > prop_indent:
            if first_checkout_line is None and CHECKOUT_RE.search(cleaned):
                first_checkout_line = idx + 1
            if first_main_guard_line is None and MAIN_REF_GUARD_RE.search(cleaned):
                first_main_guard_line = idx + 1

    has_main_ref_guard = first_main_guard_line is not None and (
        first_checkout_line is None or first_main_guard_line < first_checkout_line
    )
    return {
        "uses_reusable": uses_reusable,
        "has_environment": has_environment,
        "uses_credential_binding": uses_credential_binding,
        "job_if": job_if,
        "needs": needs,
        "has_main_ref_guard": has_main_ref_guard,
    }


def _job_can_run_on_dispatch(job_if: str) -> bool:
    if not job_if:
        return True
    if FORK_ONLY_REPO_RE.search(job_if):
        return False
    if NON_DISPATCH_EVENT_RE.search(job_if) and "workflow_dispatch" not in job_if:
        return False
    return True


def _has_guarded_ancestor(
    job_name: str,
    jobs_meta: dict[str, dict[str, object]],
) -> bool:
    visited: set[str] = set()
    stack = [job_name]
    while stack:
        current = stack.pop()
        if current in visited:
            continue
        visited.add(current)
        meta = jobs_meta.get(current)
        if meta is None:
            continue
        if bool(meta["has_main_ref_guard"]):
            return True
        deps = meta["needs"]
        if isinstance(deps, list):
            for dep in deps:
                if isinstance(dep, str) and dep not in visited:
                    stack.append(dep)
    return False


def _lint_dispatch_job(
    workflow_name: str,
    job_name: str,
    start: int,
    jobs_meta: dict[str, dict[str, object]],
) -> list[dict[str, object]]:
    meta = jobs_meta[job_name]
    if not bool(meta["uses_credential_binding"]):
        return []
    if not _job_can_run_on_dispatch(str(meta["job_if"])):
        return []
    findings: list[dict[str, object]] = []
    if not bool(meta["has_environment"]):
        findings.append({
            "rule": "require-environment-on-secret-dispatch",
            "workflow": workflow_name,
            "job": job_name,
            "line": start,
            "message": (
                f"{workflow_name}:{start} ({job_name}): "
                "secret-bearing workflow_dispatch job must bind a protected GitHub `environment:`."
            ),
        })
    if not bool(meta["uses_reusable"]) and not _has_guarded_ancestor(job_name, jobs_meta):
        findings.append({
            "rule": "require-main-ref-guard-on-secret-dispatch",
            "workflow": workflow_name,
            "job": job_name,
            "line": start,
            "message": (
                f"{workflow_name}:{start} ({job_name}): "
                "secret-bearing workflow_dispatch job must guard execution with a `refs/heads/main` check before checkout."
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
    has_dispatch = _has_workflow_dispatch(lines)
    parsed_jobs = _parse_jobs(lines)
    jobs_meta: dict[str, dict[str, object]] = {}
    for job in parsed_jobs:
        name = str(job["name"])
        jobs_meta[name] = _parse_job_metadata(
            lines,
            int(job["start"]),  # type: ignore[arg-type]
            int(job["end"]),  # type: ignore[arg-type]
        )

    findings: list[dict[str, object]] = []
    for job in parsed_jobs:
        name = str(job["name"])
        start = int(job["start"])  # type: ignore[arg-type]
        end = int(job["end"])  # type: ignore[arg-type]
        findings.extend(
            _lint_job(
                workflow_name=workflow_name,
                job_name=name,
                lines=lines,
                start=start,
                end=end,
                is_security_gate=is_security_gate,
            )
        )
        if has_dispatch:
            findings.extend(_lint_dispatch_job(workflow_name, name, start, jobs_meta))
    findings.extend(_lint_local_extension(workflow_name, text))
    return findings


_LOCAL_EXTENSION_UNSET = object()
_LOCAL_EXTENSION_MOD: object = _LOCAL_EXTENSION_UNSET


def _load_local_extension() -> object | None:
    global _LOCAL_EXTENSION_MOD
    if _LOCAL_EXTENSION_MOD is not _LOCAL_EXTENSION_UNSET:
        return _LOCAL_EXTENSION_MOD
    local_path = Path(__file__).resolve().with_name("lint_workflow_policy_local.py")
    if not local_path.is_file():
        _LOCAL_EXTENSION_MOD = None
        return None
    spec = importlib.util.spec_from_file_location("lint_workflow_policy_local", local_path)
    if spec is None or spec.loader is None:
        _LOCAL_EXTENSION_MOD = None
        return None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    _LOCAL_EXTENSION_MOD = mod
    return mod


def _lint_local_extension(workflow_name: str, text: str) -> list[dict[str, object]]:
    mod = _load_local_extension()
    if mod is None:
        return []
    fn = getattr(mod, "lint_workflow_text", None)
    if callable(fn):
        return list(fn(workflow_name, text))
    return []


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
