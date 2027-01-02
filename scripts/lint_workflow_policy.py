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
    "audit-mcp-ingress.yml", "cloudflare-access-audit.yml", "cloudflare-workers-drift.yml",
    "codeql.yml", "dependency-review.yml", "github-branch-rulesets-audit.yml",
    "githooks-kit-parity-audit.yml", "reusable-secret-contract.yml", "reusable-staged-gates.yml",
    "secret-contract-preflight.yml", "tailscale-fleet-status.yml", "verify-githooks-kit.yml",
})
_SG, _EM = DEFAULT_SECURITY_GATE_WORKFLOWS, frozenset()
_OS_WF = "groeponline/chefgroep-os/.github/workflows/"
SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
APPROVED_REUSABLE_WORKFLOW_SHAS: dict[str, frozenset[str]] = {
    f"{_OS_WF}reusable-staged-gates.yml": frozenset({"c90659352f3800696d9557014e1517ab9af75045", "7e0108e6c536a349fd7a9ccfd45cbb3958ba065c"}),
    f"{_OS_WF}verify-githooks-kit.yml": frozenset({"250de5970857263b5e09d71d1496a7d8bf311ec0"}),
}

SECRETS_RE = re.compile(r"(?:(?<![.\-])\bsecrets(?:\.[A-Za-z_][A-Za-z0-9_]*|\s*\[)|\btojson\s*\(\s*secrets(?![-])\b)", re.I)
BARE_SEC_RE = re.compile(r"(?<![.\-])\bsecrets(?![-])\b", re.I)
GH_TOK_RE = re.compile(r"\bsecrets(?:\.GITHUB_TOKEN\b|\s*\[\s*['\"]GITHUB_TOKEN['\"]\s*\])", re.I)
CHK_RE = re.compile(r"\buses:\s*['\"]?actions/checkout@", re.I)
NON_WD_RE = re.compile(r"github\.event_name\s*==\s*['\"](?:pull_request|pull_request_target|push|schedule|release)['\"]")
NON_PR_RE = re.compile(r"github\.event_name\s*==\s*['\"](?:workflow_dispatch|schedule|push|release)['\"]")
NEQ_PR_RE = re.compile(r"github\.event_name\s*!=\s*['\"]pull_request['\"]")
INP_IF_RE = re.compile(r"^(?:\$\{\{\s*)?inputs\.[A-Za-z0-9_.-]+(?:\s*\}\})?$")
FORK_OS_RE = re.compile(r"github\.repository\s*!=\s*['\"]GroepOnline/chefgroep-os['\"]")
SH_RUN_RE = re.compile(r"\b(?:chefgroep-ci-oci|commander-ci-oci|self-hosted)\b")
FORK_G_RE = re.compile(r"(?:github\.event\.pull_request\.head\.repo\.full_name\s*(?:==|!=)\s*github\.repository|github\.repository\s*(?:==|!=)\s*github\.event\.pull_request\.head\.repo\.full_name)")
W_PERM_RE = re.compile(r"(?:^|[{\s,])(?:[a-z-]+:\s*write|write-all)\b", re.I)
TEST_RE = re.compile(
    r"(?:\bpytest\b|\bunittest\b|\bnode\s+--test\b|\bnpm\s+(?:run\s+)?(?:test|verify|ci-local)\b|"
    r"\bscripts/ci(?:-local)?\.sh\b|\bscripts/verify-(?:static|network|lane)\.sh\b|"
    r"\bscripts/run_unittests\.py\b|\btests/test_[A-Za-z0-9_]+\.(?:py|sh|mjs)\b|\bvitest\b|\bplaywright\s+test\b)"
)
COE_RE = re.compile(r"^\s*(?:-\s+)?['\"]?continue-on-error['\"]?\s*:\s*(?P<v>.+?)\s*$", re.I)
JOB_RE = re.compile(r"^(\s+)([A-Za-z0-9_-]+):\s*$")
IENV_RE = re.compile(r"^env:\s*\{")
DEP_STEM_RE = re.compile(r"(?:^|[-_])deploy(?:$|[-_])", re.I)
RUN_RE = re.compile(r"^(?P<p>\s*(?:-\s+)?)['\"]?run['\"]?:\s*(?P<v>.*)$")
ML_RE = re.compile(r"^[|>][+-]?\d*$")
NPM_RE = re.compile(r"(?:^|[;&|(\s\"'])(?:npx\b|npm(?:\s+--\S+)*\s+(?:install|i)\b)")
SKIP_RE = re.compile(r"\bskipped\s*=\s*true\b", re.I)
MAIN_IF_RE = re.compile(r"(?:\bgithub\.ref\s*==\s*['\"]refs/heads/main['\"]|['\"]refs/heads/main['\"]\s*==\s*github\.ref\b)")
WD_MAIN_RE = re.compile(r"github\.event_name\s*!=\s*['\"]workflow_dispatch['\"]\s*\|\|\s*(?:github\.ref\s*==\s*['\"]refs/heads/main['\"]|['\"]refs/heads/main['\"]\s*==\s*github\.ref)")
TAG_IF_RE = re.compile(r"startsWith\s*\(\s*github\.ref\s*,\s*['\"]refs/tags/v['\"]\s*\)")
REF_P = r"(?:\$\{?GITHUB_REF(?::-[^}]*)?\}?|\$\{\{\s*github\.ref\s*\}\})"
COND_RE = re.compile(r"(?:^|[;&|]\s*)(?:if\s+|test\s+|\[\[|\[)")
STEST_RE = re.compile(r"^(?:test\s+|\[\[?\s+)")
RCMP_RE = re.compile(rf"(?:{REF_P}['\"]?\s*(?:!=|==|=)\s*['\"]?refs/heads/main(?=['\"\s;\]\)]|$)|['\"]?refs/heads/main['\"]?\s*(?:!=|==|=)\s*['\"]?{REF_P})")
REQ_RE = re.compile(rf"(?:{REF_P}['\"]?\s*(?:==|=)\s*['\"]?refs/heads/main(?=['\"\s;\]\)]|$)|['\"]?refs/heads/main['\"]?\s*(?:==|=)\s*['\"]?{REF_P})")
CASE_RE = re.compile(rf"\bcase\s+['\"]?{REF_P}['\"]?\s+in\b")
CARM_RE = re.compile(r"(?:^|[;\s|])['\"]?refs/heads/main['\"]?\s*\)")
EXIT_RE = re.compile(r"\bexit\s+[1-9]\d*\b")
BYP_RE = re.compile(r"\b(?:always|failure)\s*\(\s*\)", re.I)
NRES_RE = re.compile(r"needs\.([A-Za-z0-9_-]+)\.result")


@dataclass
class _S:
    wf: str
    job: str
    start: int
    gate: bool
    deploy: bool
    dispatch: bool
    findings: list[Finding] = field(default_factory=list)
    envs: list[tuple[int, str]] = field(default_factory=list)
    chk_or_test: bool = False
    reusable: bool = False
    has_env: bool = False
    uses_cred: bool = False
    sh: bool = False
    perm_blk: bool = False
    w_perm: bool = False
    job_if: str = ""
    bypass_if: bool = False
    needs: list[str] = field(default_factory=list)
    chk_needs: list[str] = field(default_factory=list)
    first_chk: int | None = None
    main_g: int | None = None
    tag_g: int | None = None
    fork_g: int | None = None
    sec: str = ""
    sec_ind: int = 0
    prop_ind: int | None = None
    in_run: bool = False
    run_ind: int = 0
    run_start: int = 0
    run_lines: list[str] = field(default_factory=list)


def _f(rule: str, wf: str, job: str, line: int, msg: str) -> Finding:
    return {"rule": rule, "workflow": wf, "job": job, "line": line, "message": f"{wf}:{line} ({job}): {msg}"}


def _is_deploy(wf: str, dep_wfs: frozenset[str] = frozenset()) -> bool:
    return wf in dep_wfs or bool(DEP_STEM_RE.search(Path(wf).stem))


def _bad_coe(cleaned: str) -> bool:
    m = COE_RE.match(cleaned)
    if not m:
        return False
    raw = m.group("v").strip()
    unq = raw.strip("'\"").strip()
    if unq.lower() == "true":
        return True
    if "${{" in raw:
        return re.sub(r"^\$\{\{\s*|\s*\}\}$", "", unq).strip().lower() != "false"
    return False


def _is_effective_job_if_main_guard(stripped: str) -> bool:
    if not stripped.startswith("if:"):
        return False
    expr = stripped[3:].strip()
    return ("||" not in expr and bool(MAIN_IF_RE.search(expr))) or bool(WD_MAIN_RE.search(expr))


def _is_effective_run_main_guard(run_lines: list[str]) -> bool:
    code = [ln.strip() for ln in run_lines if ln.strip() and not ln.strip().startswith("#")]
    if not code:
        return False
    if any(STEST_RE.match(ln) and REQ_RE.search(ln) for ln in code):
        return True
    if not EXIT_RE.search("\n".join(code)):
        return False
    if any(COND_RE.search(ln) and RCMP_RE.search(ln) for ln in code):
        return True
    return any(CASE_RE.search(ln) for ln in code) and any(CARM_RE.search(ln) for ln in code)


def _scan_expr(text: str, start: int) -> tuple[str, int]:
    chars: list[str] = []
    in_s, i, n = False, start, len(text)
    while i < n:
        c = text[i]
        if c == "'":
            if in_s and i + 1 < n and text[i + 1] == "'":
                i += 2
                continue
            in_s = not in_s
            i += 1
            continue
        if not in_s and c == "}" and i + 1 < n and text[i + 1] == "}":
            return "".join(chars), i + 2
        if not in_s:
            chars.append(c)
        i += 1
    return "".join(chars), n


def _has_secrets(text: str) -> bool:
    pos = 0
    while pos < len(text):
        start = text.find("${{", pos)
        if start < 0:
            return False
        body, pos = _scan_expr(text, start + 3)
        if SECRETS_RE.search(body) or BARE_SEC_RE.search(body):
            return True
    return False


def _split_flow(body: str) -> list[str]:
    out: list[str] = []
    start = depth = 0
    in_s = in_d = skip = False
    for i, c in enumerate(body):
        if skip:
            skip = False
            continue
        if c == "'" and not in_d:
            if in_s and i + 1 < len(body) and body[i + 1] == "'":
                skip = True
            elif in_s:
                in_s = False
            elif i == 0 or body[i - 1].isspace() or body[i - 1] in ":,[{(":
                in_s = True
        elif c == '"' and not in_s:
            in_d = not in_d
        elif not in_s and not in_d:
            if c in "({[":
                depth += 1
            elif c in ")}]" and depth > 0:
                depth -= 1
            elif c == "," and depth == 0:
                out.append(body[start:i])
                start = i + 1
    out.append(body[start:])
    return out


def _inline_env_keys(cleaned: str) -> list[str]:
    bi = cleaned.find("{")
    if bi < 0:
        return []
    body = cleaned[bi + 1 :]
    if "}" in body:
        body = body.rsplit("}", 1)[0]
    keys, cur = [], "env"
    for part in _split_flow(body):
        if ":" in part:
            cand = part.split(":", 1)[0].strip().strip("'\"")
            if cand:
                cur = cand
        if _has_secrets(part) and cur not in keys:
            keys.append(cur)
    if not keys and _has_secrets(cleaned):
        keys.append("env")
    return keys


def _inline_needs(stripped: str) -> list[str]:
    val = stripped.split(":", 1)[1].strip()
    if not val:
        return []
    if val.startswith("[") and val.endswith("]"):
        return [x.strip().strip("'\"") for x in val[1:-1].split(",") if x.strip().strip("'\"")]
    s = val.strip("'\"")
    return [s] if s else []


def _strip_comment(line: str) -> str:
    in_s = in_d = skip = False
    for i, c in enumerate(line):
        if skip:
            skip = False
            continue
        if c == "'" and not in_d:
            if in_s and i + 1 < len(line) and line[i + 1] == "'":
                skip = True
            elif in_s:
                in_s = False
            elif i == 0 or line[i - 1] in " \t:,[{=(-":
                in_s = True
        elif c == '"' and not in_s:
            if in_d or i == 0 or line[i - 1] in " \t:,[{=(-":
                in_d = not in_d
        elif c == "#" and not in_s and not in_d:
            if i == 0 or line[i - 1].isspace():
                return line[:i]
    return line


def _ind(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _has_trigger(lines: list[str], trig: str) -> bool:
    in_on = False
    pat = re.compile(rf"^(?:-\s+)?{re.escape(trig)}(?::\s*.*)?$")
    inl = re.compile(rf"\b{re.escape(trig)}\b")
    for raw in lines:
        s = _strip_comment(raw).rstrip().strip()
        if not s:
            continue
        if _ind(raw) == 0:
            if s.startswith("on:") and inl.search(s[3:]):
                return True
            in_on = s == "on:"
            continue
        if in_on and pat.match(s):
            return True
    return False


def _has_workflow_dispatch(lines: list[str]) -> bool:
    return _has_trigger(lines, "workflow_dispatch")


def _wf_write_perms(lines: list[str]) -> bool:
    in_p = False
    for raw in lines:
        s = _strip_comment(raw).rstrip().strip()
        if not s:
            continue
        if _ind(raw) == 0:
            if s.startswith("permissions:") and W_PERM_RE.search(s[12:]):
                return True
            in_p = s == "permissions:"
            continue
        if in_p and W_PERM_RE.search(s):
            return True
    return False


def _parse_jobs(lines: list[str]) -> list[Meta]:
    start = next((i + 1 for i, r in enumerate(lines) if _strip_comment(r).rstrip() == "jobs:"), -1)
    if start < 0:
        return []
    jobs: list[Meta] = []
    cur: Meta | None = None
    j_ind: int | None = None
    for i in range(start, len(lines)):
        raw = lines[i]
        cl = _strip_comment(raw).rstrip()
        if not cl.strip():
            continue
        if _ind(raw) == 0:
            break
        m = JOB_RE.match(cl)
        if not m:
            continue
        c = len(m.group(1))
        if j_ind is None:
            j_ind = c
        if c != j_ind:
            continue
        if cur is not None:
            cur["end"] = i
            jobs.append(cur)
        cur = {"name": m.group(2), "start": i + 1, "end": len(lines)}
    if cur is not None:
        jobs.append(cur)
    return jobs


def _chk_dep_cmd(st: _S, ln: int, text: str) -> None:
    cmd = text.strip()
    if not cmd or cmd.startswith("#"):
        return
    if NPM_RE.search(cmd):
        st.findings.append(_f("no-lockfileless-npm-in-deploy", st.wf, st.job, ln, "lockfile-less `npx`/`npm install` forbidden in deploy workflows; use `npm ci --ignore-scripts`."))
    if SKIP_RE.search(cmd):
        st.findings.append(_f("no-fail-open-secret-skip-in-deploy", st.wf, st.job, ln, "fail-open `skipped=true` bypass forbidden in deploy workflows."))


def _rec_main(st: _S, ln: int) -> None:
    if st.main_g is None:
        st.main_g = ln


def _flush_run(st: _S) -> None:
    if not st.in_run:
        return
    if (st.deploy or st.dispatch) and _is_effective_run_main_guard(st.run_lines):
        _rec_main(st, st.run_start)
    st.in_run, st.run_lines = False, []


def _step_line(st: _S, ln: int, cleaned: str) -> None:
    if CHK_RE.search(cleaned):
        st.chk_or_test = True
        if st.first_chk is None:
            st.first_chk = ln
    elif TEST_RE.search(cleaned):
        st.chk_or_test = True
    if st.first_chk is None:
        if FORK_G_RE.search(cleaned) and st.fork_g is None:
            st.fork_g = ln
        for dep in NRES_RE.findall(cleaned):
            if dep not in st.chk_needs:
                st.chk_needs.append(dep)
    rm = RUN_RE.match(cleaned)
    if not rm:
        return
    val = rm.group("v").strip()
    if ML_RE.match(val):
        st.in_run, st.run_ind, st.run_start, st.run_lines = True, len(rm.group("p")), ln, []
        return
    if st.deploy:
        _chk_dep_cmd(st, ln, val)
    if (st.deploy or st.dispatch) and _is_effective_run_main_guard([val]):
        _rec_main(st, ln)


def _chk_pin(st: _S, ln: int, stripped: str) -> None:
    val = stripped.split(":", 1)[1].strip()
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
        val = val[1:-1].strip()
    tgt, sep, ref = val.partition("@")
    allowed = APPROVED_REUSABLE_WORKFLOW_SHAS.get(tgt.strip().lower())
    if allowed is None:
        return
    rn = ref.strip().lower()
    if sep and SHA40_RE.fullmatch(rn) and rn in allowed:
        return
    exp, got = ", ".join(sorted(allowed)), (ref.strip() if sep else "<missing-ref>")
    st.findings.append(_f("approved-reusable-workflow-pin", st.wf, st.job, ln, f"reusable workflow `{tgt.strip()}` must pin approved SHA ({exp}); found `{got}`."))


def _prop_line(st: _S, ln: int, ind: int, cl: str, s: str) -> None:
    if s == "env:" or IENV_RE.match(s):
        st.sec, st.sec_ind = "job-env", ind
        if s != "env:":
            st.envs.extend((ln, k) for k in _inline_env_keys(cl))
        return
    if s == "steps:":
        st.sec, st.sec_ind = "steps", ind
        return
    if s == "needs:" or s.startswith("needs: "):
        st.sec, st.sec_ind = "needs", ind
        st.needs.extend(_inline_needs(s))
        return
    if s == "with:":
        st.sec, st.sec_ind = "with", ind
        return
    if s == "runs-on:" or s.startswith("runs-on:"):
        st.sec, st.sec_ind = "runs-on", ind
        if SH_RUN_RE.search(s):
            st.sh = True
        return
    if s == "permissions:" or s.startswith("permissions:"):
        st.sec, st.sec_ind, st.perm_blk = "permissions", ind, True
        if W_PERM_RE.search(s[12:]):
            st.w_perm = True
        return
    if st.sec == "steps" and (s.startswith("- ") or s == "-"):
        _step_line(st, ln, cl)
        return
    st.sec = ""
    if s.startswith("uses:"):
        st.reusable = True
        _chk_pin(st, ln, s)
    elif s.startswith("environment:"):
        if s.split(":", 1)[1].strip():
            st.has_env = True
        else:
            st.sec, st.sec_ind = "environment", ind
    elif s.startswith("if:"):
        st.job_if = s.split(":", 1)[1].strip()
        if _is_effective_job_if_main_guard(s):
            _rec_main(st, ln)
        if "||" not in st.job_if and TAG_IF_RE.search(st.job_if) and st.tag_g is None:
            st.tag_g = ln
        if FORK_G_RE.search(st.job_if) and st.fork_g is None:
            st.fork_g = ln
        if BYP_RE.search(s):
            st.bypass_if = True


def _sec_line(st: _S, ln: int, ind: int, cl: str, s: str) -> None:
    if ind <= st.sec_ind:
        return
    if st.sec == "job-env" and _has_secrets(cl):
        st.envs.append((ln, s.split(":", 1)[0].strip().strip("'\"")))
    elif st.sec == "needs" and s.startswith("- "):
        dep = s[2:].strip().strip("'\"")
        if dep:
            st.needs.append(dep)
    elif st.sec == "runs-on" and SH_RUN_RE.search(s):
        st.sh = True
    elif st.sec == "permissions" and W_PERM_RE.search(s):
        st.w_perm = True
    elif st.sec in ("environment", "with") and ind == st.sec_ind + 2:
        ek = "name:" if st.sec == "environment" else "environment:"
        if s.startswith(ek) and s.split(":", 1)[1].strip():
            st.has_env = True
    elif st.sec == "steps":
        _step_line(st, ln, cl)


def _lint_job(wf: str, job: str, lines: list[str], start: int, end: int, gate: bool, deploy: bool = False, dispatch: bool = False) -> tuple[list[Finding], Meta]:
    st = _S(wf, job, start, gate, deploy, dispatch)
    for idx in range(start, end):
        ln, raw = idx + 1, lines[idx]
        if not raw.strip():
            continue
        ind = _ind(raw)
        if st.in_run:
            if ind > st.run_ind:
                if st.deploy:
                    _chk_dep_cmd(st, ln, raw)
                if st.deploy or st.dispatch:
                    st.run_lines.append(raw)
                if TEST_RE.search(raw):
                    st.chk_or_test = True
                continue
            _flush_run(st)
        cl = _strip_comment(raw).rstrip()
        s = cl.strip()
        if not s:
            continue
        if st.prop_ind is None:
            st.prop_ind = ind
        if _has_secrets(GH_TOK_RE.sub("", cl)):
            st.uses_cred = True
        if st.gate and _bad_coe(cl):
            pi = st.prop_ind if st.prop_ind is not None else ind
            scope = "step" if (st.sec == "steps" and (ind > pi or s.startswith("- "))) else "job"
            st.findings.append(_f("no-continue-on-error-security-gate", wf, job, ln, f"{scope}-level `continue-on-error` is forbidden on security gate workflows."))
        if ind == st.prop_ind:
            _prop_line(st, ln, ind, cl, s)
        else:
            _sec_line(st, ln, ind, cl, s)
    _flush_run(st)
    if st.envs and st.chk_or_test:
        for ln, k in st.envs:
            st.findings.append(_f("no-job-level-secrets-with-checkout-or-test", wf, job, ln, f"job-level secret binding `{k}` forbidden on jobs with checkout/test steps; scope to step."))
    meta: Meta = {
        "name": job, "start_line": start, "is_reusable_caller": st.reusable, "has_environment": st.has_env,
        "uses_credential_binding": st.uses_cred, "is_self_hosted": st.sh, "has_checkout_or_test": st.chk_or_test,
        "has_perm_block": st.perm_blk, "has_write_perm": st.w_perm, "job_if": st.job_if,
        "has_bypass_if": st.bypass_if, "needs": st.needs, "checked_needs": st.chk_needs,
        "first_checkout_line": st.first_chk, "main_ref_guard_line": st.main_g,
        "tag_guard_line": st.tag_g, "fork_guard_line": st.fork_g,
    }
    return st.findings, meta


def _pre_chk(m: Meta, key: str) -> bool:
    g, c = m[key], m["first_checkout_line"]
    return isinstance(g, int) and not isinstance(g, bool) and (c is None or (isinstance(c, int) and not isinstance(c, bool) and g < c))


def _eff_guard(name: str, by_name: dict[str, Meta], key: str, seen: frozenset[str], chk_byp: bool = False) -> bool:
    m = by_name.get(name)
    if m is None:
        return False
    if _pre_chk(m, key):
        return True
    nxt = seen | {name}
    if bool(m.get("has_bypass_if")):
        if not chk_byp:
            return False
        deps = m.get("checked_needs", [])
        return isinstance(deps, list) and any(str(d) not in nxt and _eff_guard(str(d), by_name, key, nxt, chk_byp) for d in deps)
    deps = m.get("needs", [])
    return isinstance(deps, list) and any(str(d) not in nxt and _eff_guard(str(d), by_name, key, nxt, chk_byp) for d in deps)


def _can_wd(jif: str) -> bool:
    if not jif:
        return True
    if FORK_OS_RE.search(jif):
        return False
    return not (NON_WD_RE.search(jif) and "workflow_dispatch" not in jif)


def _can_pr(jif: str) -> bool:
    if not jif:
        return True
    if NEQ_PR_RE.search(jif) and "||" not in jif:
        return False
    if NON_PR_RE.search(jif) and "pull_request" not in jif:
        return False
    return not bool(INP_IF_RE.fullmatch(jif.strip()))


def _chk_deploy(wf: str, metas: list[Meta], by_name: dict[str, Meta]) -> list[Finding]:
    out: list[Finding] = []
    nr = [m for m in metas if not m["is_reusable_caller"]]
    if not nr:
        return out
    djs = [m for m in nr if "deploy" in str(m["name"]).lower()]
    for m in djs if djs else nr:
        jn, ln = str(m["name"]), int(m["start_line"])  # type: ignore[arg-type]
        if not m["has_environment"]:
            out.append(_f("deploy-requires-environment", wf, jn, ln, "deploy job must declare a GitHub `environment:` protection binding."))
        if not _eff_guard(jn, by_name, "main_ref_guard_line", frozenset()):
            out.append(_f("deploy-requires-main-ref-guard", wf, jn, ln, "deploy job must enforce a pre-checkout `refs/heads/main` dispatch guard."))
    return out


def _chk_dispatch(wf: str, metas: list[Meta], by_name: dict[str, Meta], wf_w: bool) -> list[Finding]:
    out: list[Finding] = []
    for m in metas:
        if not _can_wd(str(m["job_if"])):
            continue
        jn, ln = str(m["name"]), int(m["start_line"])  # type: ignore[arg-type]
        if bool(m["uses_credential_binding"]):
            if not bool(m["has_environment"]):
                out.append(_f("require-environment-on-secret-dispatch", wf, jn, ln, "secret-bearing workflow_dispatch job must bind a protected GitHub `environment:`."))
            if not bool(m["is_reusable_caller"]) and not _eff_guard(jn, by_name, "main_ref_guard_line", frozenset()):
                out.append(_f("require-main-ref-guard-on-secret-dispatch", wf, jn, ln, "secret-bearing workflow_dispatch job must guard execution with `refs/heads/main` before checkout."))
        if (bool(m["has_write_perm"]) or (wf_w and not bool(m["has_perm_block"]))) and not bool(m["is_reusable_caller"]):
            if not (_eff_guard(jn, by_name, "main_ref_guard_line", frozenset()) or _eff_guard(jn, by_name, "tag_guard_line", frozenset())):
                out.append(_f("require-main-ref-guard-on-write-dispatch", wf, jn, ln, "write-permission workflow_dispatch job must guard execution with `refs/heads/main` before checkout."))
    return out


def _chk_sh_pr(wf: str, metas: list[Meta], by_name: dict[str, Meta]) -> list[Finding]:
    out: list[Finding] = []
    for m in metas:
        if bool(m["is_reusable_caller"]) or not bool(m["is_self_hosted"]) or not bool(m["has_checkout_or_test"]):
            continue
        if not _can_pr(str(m["job_if"])):
            continue
        jn, ln = str(m["name"]), int(m["start_line"])  # type: ignore[arg-type]
        if not _eff_guard(jn, by_name, "fork_guard_line", frozenset(), chk_byp=True):
            out.append(_f("require-fork-guard-on-self-hosted-pr", wf, jn, ln, "self-hosted pull_request job must enforce a fork guard (`head.repo.full_name == github.repository`) before checkout."))
    return out


_LOCAL_UNSET = object()
_LOCAL_MOD: object = _LOCAL_UNSET


def _load_local() -> object | None:
    global _LOCAL_MOD
    if _LOCAL_MOD is _LOCAL_UNSET:
        lp = Path(__file__).resolve().with_name("lint_workflow_policy_local.py")
        spec = importlib.util.spec_from_file_location("lint_workflow_policy_local", lp) if lp.is_file() else None
        if spec and spec.loader:
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            _LOCAL_MOD = mod
        else:
            _LOCAL_MOD = None
    return _LOCAL_MOD


def lint_workflow_text(workflow_name: str, text: str, security_gates: frozenset[str] = _SG, deploy_workflows: frozenset[str] = _EM) -> list[Finding]:
    lines = text.splitlines()
    gate = workflow_name in security_gates
    local = _load_local()
    deploy = (local is None) and _is_deploy(workflow_name, deploy_workflows)
    wd, pr, wf_w = _has_trigger(lines, "workflow_dispatch"), _has_trigger(lines, "pull_request"), _wf_write_perms(lines)
    findings: list[Finding] = []
    metas: list[Meta] = []
    for job in _parse_jobs(lines):
        jf, meta = _lint_job(workflow_name, str(job["name"]), lines, int(job["start"]), int(job["end"]), gate, deploy, wd)  # type: ignore[arg-type]
        findings.extend(jf)
        metas.append(meta)
    by_name = {str(m["name"]): m for m in metas}
    if deploy:
        findings.extend(_chk_deploy(workflow_name, metas, by_name))
    if wd:
        findings.extend(_chk_dispatch(workflow_name, metas, by_name, wf_w))
    if pr:
        findings.extend(_chk_sh_pr(workflow_name, metas, by_name))
    if local is not None:
        fn = getattr(local, "lint_workflow_text", None)
        if callable(fn):
            seen = {(f.get("rule"), f.get("workflow"), f.get("job"), f.get("line")) for f in findings}
            for extra in list(fn(workflow_name, text)):
                k = (extra.get("rule"), extra.get("workflow"), extra.get("job"), extra.get("line"))
                if k not in seen:
                    seen.add(k)
                    findings.append(extra)
    return findings


def lint_workflow_file(path: Path, security_gates: frozenset[str] = _SG, deploy_workflows: frozenset[str] = _EM) -> list[Finding]:
    return lint_workflow_text(path.name, path.read_text(encoding="utf-8"), security_gates, deploy_workflows)


def _git_root(wf_dir: Path) -> Path:
    p = wf_dir.resolve()
    while not p.exists() and p.parent != p:
        p = p.parent
    return Path(subprocess.check_output(["git", "-C", str(p), "rev-parse", "--show-toplevel"], stderr=subprocess.PIPE).decode("utf-8").strip()).resolve()


def _staged_entries(root: Path, rel_dir: str) -> list[tuple[str, str]]:
    raw = subprocess.check_output(["git", "-C", str(root), "-c", "core.quotePath=false", "ls-files", "-s", "-z", "--", rel_dir], stderr=subprocess.PIPE)
    tp = PurePosixPath(rel_dir)
    sel: dict[str, tuple[int, str]] = {}
    for entry in raw.decode("utf-8", errors="surrogateescape").split("\0"):
        if not entry or "\t" not in entry:
            continue
        meta, rp = entry.split("\t", 1)
        parts = meta.split()
        if len(parts) != 3 or not parts[0].startswith("100"):
            continue
        p = PurePosixPath(rp)
        if p.parent != tp or p.suffix not in {".yml", ".yaml"}:
            continue
        st = int(parts[2])
        prev = sel.get(rp)
        if prev is None or st == 0 or (prev[0] != 0 and st > prev[0]):
            sel[rp] = (st, parts[1])
    return [(rp, sel[rp][1]) for rp in sorted(sel)]


def lint_staged_workflows(workflows_dir: Path, security_gates: frozenset[str] = _SG, deploy_workflows: frozenset[str] = _EM) -> list[Finding]:
    root = _git_root(workflows_dir)
    rel_dir = workflows_dir.resolve().relative_to(root).as_posix()
    findings: list[Finding] = []
    for rp, oid in _staged_entries(root, rel_dir):
        blob = subprocess.check_output(["git", "-C", str(root), "cat-file", "blob", oid], stderr=subprocess.PIPE)
        findings.extend(lint_workflow_text(PurePosixPath(rp).name, blob.decode("utf-8"), security_gates, deploy_workflows))
    return findings


def lint_workflows_dir(workflows_dir: Path, security_gates: frozenset[str] = _SG, deploy_workflows: frozenset[str] = _EM) -> list[Finding]:
    if not workflows_dir.is_dir():
        raise FileNotFoundError(f"Workflows directory not found: {workflows_dir}")
    findings: list[Finding] = []
    for path in sorted(p for p in workflows_dir.iterdir() if p.is_file() and p.suffix in {".yml", ".yaml"}):
        findings.extend(lint_workflow_file(path, security_gates, deploy_workflows))
    return findings


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    add = ap.add_argument
    add("--workflows-dir", type=Path, default=None)
    add("--staged", action="store_true")
    add("--security-gate", action="append", default=[])
    add("--deploy-workflow", action="append", default=[])
    add("--report-only", action="store_true")
    add("--json", action="store_true")
    add("--check", action="store_true")
    args = ap.parse_args(argv)
    gates, deps = DEFAULT_SECURITY_GATE_WORKFLOWS | frozenset(args.security_gate), frozenset(args.deploy_workflow)
    use_staged = args.staged or (args.workflows_dir is None and bool(os.environ.get("GIT_INDEX_FILE")))
    wf_dir = args.workflows_dir if args.workflows_dir is not None else ROOT / ".github" / "workflows"
    findings = lint_staged_workflows(wf_dir, gates, deps) if use_staged else lint_workflows_dir(wf_dir, gates, deps)
    if args.json:
        print(json.dumps({"ok": len(findings) == 0, "report_only": args.report_only, "findings": findings}, indent=2))
    elif findings:
        lvl = "warning" if args.report_only else "error"
        for item in findings:
            print(f"::{lvl} title=Workflow policy violation::{item['message']}", file=sys.stderr)
        print(f"workflow-policy ({'report-only' if args.report_only else 'enforcing'}): {len(findings)} violation(s) found in {wf_dir}", file=sys.stderr)
    else:
        print(f"workflow-policy: OK ({wf_dir})")
    return 1 if findings and not args.report_only else 0


if __name__ == "__main__":
    raise SystemExit(main())
