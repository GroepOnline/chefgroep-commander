#!/usr/bin/env python3
"""Static GitHub Actions workflow security policy linter (stdlib-only)."""
from __future__ import annotations

import argparse
from dataclasses import dataclass, field
import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
Finding = dict[str, object]
Meta = dict[str, object]

DEFAULT_SECURITY_GATE_WORKFLOWS = frozenset({
    "audit-mcp-ingress.yml", "cloudflare-access-audit.yml",
    "cloudflare-workers-drift.yml", "codeql.yml", "dependency-review.yml",
    "github-branch-rulesets-audit.yml", "githooks-kit-parity-audit.yml",
    "reusable-secret-contract.yml", "reusable-staged-gates.yml",
    "secret-contract-preflight.yml", "tailscale-fleet-status.yml",
    "verify-githooks-kit.yml",
})
SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
APPROVED_REUSABLE_WORKFLOW_SHAS: dict[str, frozenset[str]] = {
    "groeponline/chefgroep-os/.github/workflows/reusable-staged-gates.yml": frozenset({
        "c90659352f3800696d9557014e1517ab9af75045",
    }),
}

SECRETS_EXPR_RE = re.compile(r"(?:(?<![.\-])\bsecrets(?:\.[A-Za-z_][A-Za-z0-9_]*|\s*\[)|\btojson\s*\(\s*secrets(?![-])\b)", re.IGNORECASE)
BARE_SECRETS_RE = re.compile(r"(?<![.\-])\bsecrets(?![-])\b", re.IGNORECASE)
GITHUB_TOKEN_REF_RE = re.compile(r"\bsecrets(?:\.GITHUB_TOKEN\b|\s*\[\s*['\"]GITHUB_TOKEN['\"]\s*\])", re.IGNORECASE)
CHECKOUT_RE = re.compile(r"\buses:\s*['\"]?actions/checkout@", re.IGNORECASE)
NON_DISPATCH_EVENT_RE = re.compile(r"github\.event_name\s*==\s*['\"](?:pull_request|pull_request_target|push|schedule|release)['\"]")
FORK_ONLY_REPO_RE = re.compile(r"github\.repository\s*!=\s*['\"]GroepOnline/chefgroep-os['\"]")
TEST_STEP_RE = re.compile(
    r"(?:\bpytest\b|\bunittest\b|\bnode\s+--test\b|\bnpm\s+(?:run\s+)?(?:test|verify|ci-local)\b|"
    r"\bscripts/ci(?:-local)?\.sh\b|\bscripts/verify-(?:static|network|lane)\.sh\b|"
    r"\bscripts/run_unittests\.py\b|\btests/test_[A-Za-z0-9_]+\.(?:py|sh|mjs)\b|\bvitest\b|\bplaywright\s+test\b)"
)
CONTINUE_ON_ERROR_RE = re.compile(r"^\s*(?:-\s+)?['\"]?continue-on-error['\"]?\s*:\s*(?P<value>.+?)\s*$", re.IGNORECASE)
JOB_KEY_RE = re.compile(r"^(\s+)([A-Za-z0-9_-]+):\s*$")
INLINE_ENV_RE = re.compile(r"^env:\s*\{")
DEPLOY_WORKFLOW_STEM_RE = re.compile(r"(?:^|[-_])deploy(?:$|[-_])", re.IGNORECASE)
RUN_LINE_RE = re.compile(r"^(?P<prefix>\s*(?:-\s+)?)['\"]?run['\"]?:\s*(?P<value>.*)$")
MULTILINE_SCALAR_RE = re.compile(r"^[|>][+-]?\d*$")
LOCKFILELESS_NPM_RE = re.compile(r"(?:^|[;&|(\s\"'])(?:npx\b|npm(?:\s+--\S+)*\s+(?:install|i)\b)")
FAIL_OPEN_SKIP_RE = re.compile(r"\bskipped\s*=\s*true\b", re.IGNORECASE)
JOB_IF_MAIN_GUARD_RE = re.compile(r"(?:\bgithub\.ref\s*==\s*['\"]refs/heads/main['\"]|['\"]refs/heads/main['\"]\s*==\s*github\.ref\b)")
REF_VAR_PATTERN = r"(?:\$\{?GITHUB_REF(?::-[^}]*)?\}?|\$\{\{\s*github\.ref\s*\}\})"
RUN_CONDITIONAL_START_RE = re.compile(r"(?:^|[;&|]\s*)(?:if\s+|test\s+|\[\[|\[)")
RUN_STANDALONE_TEST_RE = re.compile(r"^(?:test\s+|\[\[?\s+)")
RUN_REF_COMPARE_RE = re.compile(rf"(?:{REF_VAR_PATTERN}['\"]?\s*(?:!=|==|=)\s*['\"]?refs/heads/main(?=['\"\s;\]\)]|$)|['\"]?refs/heads/main['\"]?\s*(?:!=|==|=)\s*['\"]?{REF_VAR_PATTERN})")
RUN_REF_EQ_RE = re.compile(rf"(?:{REF_VAR_PATTERN}['\"]?\s*(?:==|=)\s*['\"]?refs/heads/main(?=['\"\s;\]\)]|$)|['\"]?refs/heads/main['\"]?\s*(?:==|=)\s*['\"]?{REF_VAR_PATTERN})")
RUN_CASE_REF_RE = re.compile(rf"\bcase\s+['\"]?{REF_VAR_PATTERN}['\"]?\s+in\b")
RUN_CASE_MAIN_ARM_RE = re.compile(r"(?:^|[;\s|])['\"]?refs/heads/main['\"]?\s*\)")
RUN_FAIL_CLOSED_EXIT_RE = re.compile(r"\bexit\s+[1-9]\d*\b")
BYPASS_IF_RE = re.compile(r"\b(?:always|failure)\s*\(\s*\)", re.IGNORECASE)


@dataclass
class _JobLintState:
    wf: str
    job: str
    start_line: int
    is_gate: bool
    is_deploy: bool
    has_dispatch: bool
    findings: list[Finding] = field(default_factory=list)
    env_bindings: list[tuple[int, str]] = field(default_factory=list)
    has_checkout_or_test: bool = False
    is_reusable_caller: bool = False
    has_environment: bool = False
    uses_cred: bool = False
    job_if: str = ""
    has_bypass_if: bool = False
    needs: list[str] = field(default_factory=list)
    first_checkout: int | None = None
    main_guard: int | None = None
    section: str = ""
    section_indent: int = 0
    prop_indent: int | None = None
    in_run: bool = False
    run_indent: int = 0
    run_start: int = 0
    run_lines: list[str] = field(default_factory=list)


def _finding(rule: str, wf: str, job: str, line: int, msg: str) -> Finding:
    return {"rule": rule, "workflow": wf, "job": job, "line": line, "message": f"{wf}:{line} ({job}): {msg}"}


def _is_deploy_workflow(workflow_name: str, deploy_workflows: frozenset[str] = frozenset()) -> bool:
    return workflow_name in deploy_workflows or bool(DEPLOY_WORKFLOW_STEM_RE.search(Path(workflow_name).stem))


def _is_disallowed_continue_on_error(cleaned: str) -> bool:
    match = CONTINUE_ON_ERROR_RE.match(cleaned)
    if not match:
        return False
    raw_value = match.group("value").strip()
    unquoted = raw_value.strip("'\"").strip()
    if unquoted.lower() == "true":
        return True
    if "${{" in raw_value:
        return re.sub(r"^\$\{\{\s*|\s*\}\}$", "", unquoted).strip().lower() != "false"
    return False


def _is_effective_job_if_main_guard(stripped: str) -> bool:
    if not stripped.startswith("if:"):
        return False
    expr = stripped[3:].strip()
    return "||" not in expr and bool(JOB_IF_MAIN_GUARD_RE.search(expr))


def _is_effective_run_main_guard(run_lines: list[str]) -> bool:
    code_lines = [line.strip() for line in run_lines if line.strip() and not line.strip().startswith("#")]
    if not code_lines:
        return False
    for line in code_lines:
        if RUN_STANDALONE_TEST_RE.match(line) and RUN_REF_EQ_RE.search(line):
            return True
    block = "\n".join(code_lines)
    if not RUN_FAIL_CLOSED_EXIT_RE.search(block):
        return False
    for line in code_lines:
        if RUN_CONDITIONAL_START_RE.search(line) and RUN_REF_COMPARE_RE.search(line):
            return True
    return any(RUN_CASE_REF_RE.search(line) for line in code_lines) and any(RUN_CASE_MAIN_ARM_RE.search(line) for line in code_lines)


def _scan_actions_expression(text: str, start: int) -> tuple[str, int]:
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
    entries: list[str] = []
    start = depth = 0
    in_single = in_double = skip_next = False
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


def _extract_inline_needs(stripped: str) -> list[str]:
    raw_val = stripped.split(":", 1)[1].strip()
    if not raw_val:
        return []
    if raw_val.startswith("[") and raw_val.endswith("]"):
        return [item.strip().strip("'\"") for item in raw_val[1:-1].split(",") if item.strip().strip("'\"")]
    single = raw_val.strip("'\"")
    return [single] if single else []


def _strip_comment(line: str) -> str:
    in_single = in_double = skip_next = False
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


def _has_workflow_dispatch(lines: list[str]) -> bool:
    in_on = False
    for raw in lines:
        stripped = _strip_comment(raw).rstrip().strip()
        if not stripped:
            continue
        if _indent_of(raw) == 0:
            if stripped.startswith("on:") and "workflow_dispatch" in stripped:
                return True
            in_on = stripped == "on:"
            continue
        if in_on and re.match(r"^(?:-\s+)?workflow_dispatch(?::\s*.*)?$", stripped):
            return True
    return False


def _parse_jobs(lines: list[str]) -> list[Meta]:
    jobs_start = -1
    for idx, raw in enumerate(lines):
        if _strip_comment(raw).rstrip() == "jobs:":
            jobs_start = idx + 1
            break
    if jobs_start < 0:
        return []
    jobs: list[Meta] = []
    current: Meta | None = None
    job_indent: int | None = None
    for idx in range(jobs_start, len(lines)):
        raw = lines[idx]
        cleaned = _strip_comment(raw).rstrip()
        if not cleaned.strip():
            continue
        if _indent_of(raw) == 0:
            break
        match = JOB_KEY_RE.match(cleaned)
        if not match:
            continue
        cand = len(match.group(1))
        if job_indent is None:
            job_indent = cand
        if cand != job_indent:
            continue
        if current is not None:
            current["end"] = idx
            jobs.append(current)
        current = {"name": match.group(2), "start": idx + 1, "end": len(lines)}
    if current is not None:
        jobs.append(current)
    return jobs


def _check_deploy_run_command(st: _JobLintState, line_no: int, text: str) -> None:
    cmd = text.strip()
    if not cmd or cmd.startswith("#"):
        return
    if LOCKFILELESS_NPM_RE.search(cmd):
        st.findings.append(_finding("no-lockfileless-npm-in-deploy", st.wf, st.job, line_no, "lockfile-less `npx` or `npm install` is forbidden in deploy workflows; use `npm ci --ignore-scripts` and invoke `./node_modules/.bin/`."))
    if FAIL_OPEN_SKIP_RE.search(cmd):
        st.findings.append(_finding("no-fail-open-secret-skip-in-deploy", st.wf, st.job, line_no, "fail-open `skipped=true` bypass is forbidden in deploy workflows; fail closed via a required-credential contract check."))


def _record_main_ref_guard(st: _JobLintState, line_no: int) -> None:
    if st.main_guard is None:
        st.main_guard = line_no


def _flush_run_block(st: _JobLintState) -> None:
    if not st.in_run:
        return
    if (st.is_deploy or st.has_dispatch) and _is_effective_run_main_guard(st.run_lines):
        _record_main_ref_guard(st, st.run_start)
    st.in_run = False
    st.run_lines = []


def _process_run_block_line(st: _JobLintState, line_no: int, raw: str) -> None:
    if st.is_deploy:
        _check_deploy_run_command(st, line_no, raw)
    if st.is_deploy or st.has_dispatch:
        st.run_lines.append(raw)
    if TEST_STEP_RE.search(raw):
        st.has_checkout_or_test = True


def _handle_step_line(st: _JobLintState, line_no: int, cleaned: str) -> None:
    if CHECKOUT_RE.search(cleaned):
        st.has_checkout_or_test = True
        if st.first_checkout is None:
            st.first_checkout = line_no
    elif TEST_STEP_RE.search(cleaned):
        st.has_checkout_or_test = True
    run_match = RUN_LINE_RE.match(cleaned)
    if not run_match:
        return
    run_val = run_match.group("value").strip()
    if MULTILINE_SCALAR_RE.match(run_val):
        st.in_run, st.run_indent, st.run_start, st.run_lines = True, len(run_match.group("prefix")), line_no, []
        return
    if st.is_deploy:
        _check_deploy_run_command(st, line_no, run_val)
    if (st.is_deploy or st.has_dispatch) and _is_effective_run_main_guard([run_val]):
        _record_main_ref_guard(st, line_no)


def _check_security_gate_continue_on_error(st: _JobLintState, line_no: int, indent: int, cleaned: str, stripped: str) -> None:
    if not st.is_gate or not _is_disallowed_continue_on_error(cleaned):
        return
    prop_indent = st.prop_indent if st.prop_indent is not None else indent
    scope = "step" if (st.section == "steps" and (indent > prop_indent or stripped.startswith("- "))) else "job"
    st.findings.append(_finding("no-continue-on-error-security-gate", st.wf, st.job, line_no, f"{scope}-level `continue-on-error` is forbidden on security gate workflows."))


def _check_reusable_workflow_pin(st: _JobLintState, line_no: int, stripped: str) -> None:
    raw_val = stripped.split(":", 1)[1].strip()
    if len(raw_val) >= 2 and raw_val[0] == raw_val[-1] and raw_val[0] in ("'", '"'):
        raw_val = raw_val[1:-1].strip()
    target, sep, ref = raw_val.partition("@")
    allowed = APPROVED_REUSABLE_WORKFLOW_SHAS.get(target.strip().lower())
    if allowed is None:
        return
    ref_norm = ref.strip().lower()
    if sep and SHA40_RE.fullmatch(ref_norm) and ref_norm in allowed:
        return
    expected, found = ", ".join(sorted(allowed)), (ref.strip() if sep else "<missing-ref>")
    st.findings.append(_finding("approved-reusable-workflow-pin", st.wf, st.job, line_no, f"reusable workflow `{target.strip()}` must pin an approved commit SHA ({expected}); found `{found}`."))


def _handle_job_property_line(st: _JobLintState, line_no: int, indent: int, cleaned: str, stripped: str) -> None:
    if stripped == "env:" or INLINE_ENV_RE.match(stripped):
        st.section, st.section_indent = "job-env", indent
        if stripped != "env:":
            for key in _extract_inline_env_binding_keys(cleaned):
                st.env_bindings.append((line_no, key))
        return
    if stripped == "steps:":
        st.section, st.section_indent = "steps", indent
        return
    if stripped == "needs:" or stripped.startswith("needs: "):
        st.section, st.section_indent = "needs", indent
        st.needs.extend(_extract_inline_needs(stripped))
        return
    if stripped == "with:":
        st.section, st.section_indent = "with", indent
        return
    if st.section == "steps" and (stripped.startswith("- ") or stripped == "-"):
        _handle_step_line(st, line_no, cleaned)
        return
    st.section = ""
    if stripped.startswith("uses:"):
        st.is_reusable_caller = True
        _check_reusable_workflow_pin(st, line_no, stripped)
    elif stripped.startswith("environment:"):
        if stripped.split(":", 1)[1].strip():
            st.has_environment = True
        else:
            st.section, st.section_indent = "environment", indent
    elif stripped.startswith("if:"):
        st.job_if = stripped.split(":", 1)[1].strip()
        if _is_effective_job_if_main_guard(stripped):
            _record_main_ref_guard(st, line_no)
        if BYPASS_IF_RE.search(stripped):
            st.has_bypass_if = True


def _handle_section_body_line(st: _JobLintState, line_no: int, indent: int, cleaned: str, stripped: str) -> None:
    if indent <= st.section_indent:
        return
    if st.section == "job-env":
        if _has_secrets_expr(cleaned):
            st.env_bindings.append((line_no, stripped.split(":", 1)[0].strip().strip("'\"")))
    elif st.section == "needs":
        if stripped.startswith("- "):
            dep = stripped[2:].strip().strip("'\"")
            if dep:
                st.needs.append(dep)
    elif st.section in ("environment", "with") and indent == st.section_indent + 2:
        expected_key = "name:" if st.section == "environment" else "environment:"
        if stripped.startswith(expected_key) and stripped.split(":", 1)[1].strip():
            st.has_environment = True
    elif st.section == "steps":
        _handle_step_line(st, line_no, cleaned)


def _lint_job_line(st: _JobLintState, line_no: int, raw: str) -> None:
    if not raw.strip():
        return
    indent = _indent_of(raw)
    if st.in_run:
        if indent > st.run_indent:
            _process_run_block_line(st, line_no, raw)
            return
        _flush_run_block(st)
    cleaned = _strip_comment(raw).rstrip()
    stripped = cleaned.strip()
    if not stripped:
        return
    if st.prop_indent is None:
        st.prop_indent = indent
    if _has_secrets_expr(GITHUB_TOKEN_REF_RE.sub("", cleaned)):
        st.uses_cred = True
    _check_security_gate_continue_on_error(st, line_no, indent, cleaned, stripped)
    if indent == st.prop_indent:
        _handle_job_property_line(st, line_no, indent, cleaned, stripped)
    else:
        _handle_section_body_line(st, line_no, indent, cleaned, stripped)


def _lint_job(wf: str, job: str, lines: list[str], start: int, end: int, is_gate: bool, is_deploy: bool = False, has_dispatch: bool = False) -> tuple[list[Finding], Meta]:
    st = _JobLintState(wf, job, start, is_gate, is_deploy, has_dispatch)
    for idx in range(start, end):
        _lint_job_line(st, idx + 1, lines[idx])
    _flush_run_block(st)
    if st.env_bindings and st.has_checkout_or_test:
        for line_no, env_key in st.env_bindings:
            st.findings.append(_finding("no-job-level-secrets-with-checkout-or-test", wf, job, line_no, f"job-level secret binding `{env_key}` is forbidden on jobs with checkout or test steps; scope secrets to the specific step that requires them."))
    meta: Meta = {
        "name": job, "start_line": start, "is_reusable_caller": st.is_reusable_caller,
        "has_environment": st.has_environment, "uses_credential_binding": st.uses_cred,
        "job_if": st.job_if, "has_bypass_if": st.has_bypass_if, "needs": st.needs,
        "first_checkout_line": st.first_checkout, "main_ref_guard_line": st.main_guard,
    }
    return st.findings, meta


def _job_has_direct_main_guard(meta: Meta) -> bool:
    guard_line, checkout_line = meta["main_ref_guard_line"], meta["first_checkout_line"]
    return isinstance(guard_line, int) and (checkout_line is None or (isinstance(checkout_line, int) and guard_line < checkout_line))


def _job_has_effective_main_guard(job_name: str, meta_by_name: dict[str, Meta], visited: frozenset[str]) -> bool:
    meta = meta_by_name.get(job_name)
    if meta is None:
        return False
    if _job_has_direct_main_guard(meta):
        return True
    if bool(meta.get("has_bypass_if")):
        return False
    next_visited = visited | {job_name}
    needs = meta.get("needs", [])
    return isinstance(needs, list) and any(str(dep) not in next_visited and _job_has_effective_main_guard(str(dep), meta_by_name, next_visited) for dep in needs)


def _job_can_run_on_dispatch(job_if: str) -> bool:
    if not job_if:
        return True
    if FORK_ONLY_REPO_RE.search(job_if):
        return False
    return not (NON_DISPATCH_EVENT_RE.search(job_if) and "workflow_dispatch" not in job_if)


def _check_deploy_workflow_guards(wf: str, job_metas: list[Meta], meta_by_name: dict[str, Meta]) -> list[Finding]:
    findings: list[Finding] = []
    non_reusable = [meta for meta in job_metas if not meta["is_reusable_caller"]]
    if not non_reusable:
        return findings
    deploy_jobs = [meta for meta in non_reusable if "deploy" in str(meta["name"]).lower()]
    for meta in deploy_jobs if deploy_jobs else non_reusable:
        job_name, line_no = str(meta["name"]), int(meta["start_line"])  # type: ignore[arg-type]
        if not meta["has_environment"]:
            findings.append(_finding("deploy-requires-environment", wf, job_name, line_no, "deploy job must declare a GitHub `environment:` protection binding."))
        if not _job_has_effective_main_guard(job_name, meta_by_name, frozenset()):
            findings.append(_finding("deploy-requires-main-ref-guard", wf, job_name, line_no, "deploy job must enforce a pre-checkout `refs/heads/main` dispatch guard."))
    return findings


def _check_dispatch_workflow_guards(wf: str, job_metas: list[Meta], meta_by_name: dict[str, Meta]) -> list[Finding]:
    findings: list[Finding] = []
    for meta in job_metas:
        if not bool(meta["uses_credential_binding"]) or not _job_can_run_on_dispatch(str(meta["job_if"])):
            continue
        job_name, line_no = str(meta["name"]), int(meta["start_line"])  # type: ignore[arg-type]
        if not bool(meta["has_environment"]):
            findings.append(_finding("require-environment-on-secret-dispatch", wf, job_name, line_no, "secret-bearing workflow_dispatch job must bind a protected GitHub `environment:`."))
        if not bool(meta["is_reusable_caller"]) and not _job_has_effective_main_guard(job_name, meta_by_name, frozenset()):
            findings.append(_finding("require-main-ref-guard-on-secret-dispatch", wf, job_name, line_no, "secret-bearing workflow_dispatch job must guard execution with a `refs/heads/main` check before checkout."))
    return findings


_LOCAL_EXT_UNSET = object()
_LOCAL_EXT_MOD: object = _LOCAL_EXT_UNSET


def _load_local_extension() -> object | None:
    global _LOCAL_EXT_MOD
    if _LOCAL_EXT_MOD is _LOCAL_EXT_UNSET:
        local_path = Path(__file__).resolve().with_name("lint_workflow_policy_local.py")
        spec = importlib.util.spec_from_file_location("lint_workflow_policy_local", local_path) if local_path.is_file() else None
        if spec and spec.loader:
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            _LOCAL_EXT_MOD = mod
        else:
            _LOCAL_EXT_MOD = None
    return _LOCAL_EXT_MOD


def _lint_local_extension(wf: str, text: str) -> list[Finding]:
    mod = _load_local_extension()
    fn = getattr(mod, "lint_workflow_text", None) if mod is not None else None
    return list(fn(wf, text)) if callable(fn) else []


def lint_workflow_text(workflow_name: str, text: str, security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS, deploy_workflows: frozenset[str] = frozenset()) -> list[Finding]:
    lines = text.splitlines()
    is_gate = workflow_name in security_gates
    has_local_ext = _load_local_extension() is not None
    is_deploy = (not has_local_ext) and _is_deploy_workflow(workflow_name, deploy_workflows=deploy_workflows)
    has_dispatch = _has_workflow_dispatch(lines)
    findings: list[Finding] = []
    job_metas: list[Meta] = []
    for job in _parse_jobs(lines):
        jf, meta = _lint_job(workflow_name, str(job["name"]), lines, int(job["start"]), int(job["end"]), is_gate, is_deploy, has_dispatch)  # type: ignore[arg-type]
        findings.extend(jf)
        job_metas.append(meta)
    meta_by_name = {str(m["name"]): m for m in job_metas}
    if is_deploy:
        findings.extend(_check_deploy_workflow_guards(workflow_name, job_metas, meta_by_name))
    if has_dispatch:
        findings.extend(_check_dispatch_workflow_guards(workflow_name, job_metas, meta_by_name))
    if has_local_ext:
        seen = {(f.get("rule"), f.get("workflow"), f.get("job"), f.get("line")) for f in findings}
        for extra in _lint_local_extension(workflow_name, text):
            key = (extra.get("rule"), extra.get("workflow"), extra.get("job"), extra.get("line"))
            if key not in seen:
                seen.add(key)
                findings.append(extra)
    return findings


def lint_workflow_file(path: Path, security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS, deploy_workflows: frozenset[str] = frozenset()) -> list[Finding]:
    return lint_workflow_text(path.name, path.read_text(encoding="utf-8"), security_gates, deploy_workflows)


def _resolve_git_root(workflows_dir: Path) -> Path:
    probe = workflows_dir.resolve()
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    return Path(subprocess.check_output(["git", "-C", str(probe), "rev-parse", "--show-toplevel"], stderr=subprocess.PIPE).decode("utf-8").strip()).resolve()


def _iter_staged_workflow_entries(repo_root: Path, rel_dir: str) -> list[tuple[str, str]]:
    raw = subprocess.check_output(["git", "-C", str(repo_root), "-c", "core.quotePath=false", "ls-files", "-s", "-z", "--", rel_dir], stderr=subprocess.PIPE)
    target_parent = PurePosixPath(rel_dir)
    selected: dict[str, tuple[int, str]] = {}
    for entry in raw.decode("utf-8", errors="surrogateescape").split("\0"):
        if not entry or "\t" not in entry:
            continue
        meta, rel_path = entry.split("\t", 1)
        parts = meta.split()
        if len(parts) != 3 or not parts[0].startswith("100"):
            continue
        p = PurePosixPath(rel_path)
        if p.parent != target_parent or p.suffix not in {".yml", ".yaml"}:
            continue
        stage = int(parts[2])
        prev = selected.get(rel_path)
        if prev is None or stage == 0 or (prev[0] != 0 and stage > prev[0]):
            selected[rel_path] = (stage, parts[1])
    return [(rp, selected[rp][1]) for rp in sorted(selected)]


def lint_staged_workflows(workflows_dir: Path, security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS, deploy_workflows: frozenset[str] = frozenset()) -> list[Finding]:
    repo_root = _resolve_git_root(workflows_dir)
    rel_dir = workflows_dir.resolve().relative_to(repo_root).as_posix()
    findings: list[Finding] = []
    for rel_path, oid in _iter_staged_workflow_entries(repo_root, rel_dir):
        blob = subprocess.check_output(["git", "-C", str(repo_root), "cat-file", "blob", oid], stderr=subprocess.PIPE)
        findings.extend(lint_workflow_text(PurePosixPath(rel_path).name, blob.decode("utf-8"), security_gates, deploy_workflows))
    return findings


def lint_workflows_dir(workflows_dir: Path, security_gates: frozenset[str] = DEFAULT_SECURITY_GATE_WORKFLOWS, deploy_workflows: frozenset[str] = frozenset()) -> list[Finding]:
    if not workflows_dir.is_dir():
        raise FileNotFoundError(f"Workflows directory not found: {workflows_dir}")
    findings: list[Finding] = []
    for path in sorted(p for p in workflows_dir.iterdir() if p.is_file() and p.suffix in {".yml", ".yaml"}):
        findings.extend(lint_workflow_file(path, security_gates, deploy_workflows))
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workflows-dir", type=Path, default=None)
    parser.add_argument("--staged", action="store_true")
    parser.add_argument("--security-gate", action="append", default=[])
    parser.add_argument("--deploy-workflow", action="append", default=[])
    parser.add_argument("--report-only", action="store_true")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)

    security_gates = DEFAULT_SECURITY_GATE_WORKFLOWS | frozenset(args.security_gate)
    deploy_workflows = frozenset(args.deploy_workflow)
    use_staged = args.staged or (args.workflows_dir is None and bool(os.environ.get("GIT_INDEX_FILE")))
    workflows_dir = args.workflows_dir if args.workflows_dir is not None else ROOT / ".github" / "workflows"
    findings = lint_staged_workflows(workflows_dir, security_gates, deploy_workflows) if use_staged else lint_workflows_dir(workflows_dir, security_gates, deploy_workflows)

    if args.json:
        print(json.dumps({"ok": len(findings) == 0, "report_only": args.report_only, "findings": findings}, indent=2))
    elif findings:
        level = "warning" if args.report_only else "error"
        for item in findings:
            print(f"::{level} title=Workflow policy violation::{item['message']}", file=sys.stderr)
        mode = "report-only" if args.report_only else "enforcing"
        print(f"workflow-policy ({mode}): {len(findings)} violation(s) found in {workflows_dir}", file=sys.stderr)
    else:
        print(f"workflow-policy: OK ({workflows_dir})")

    return 1 if findings and not args.report_only else 0


if __name__ == "__main__":
    raise SystemExit(main())
