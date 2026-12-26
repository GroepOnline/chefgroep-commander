#!/usr/bin/env python3
"""Mandatory verify-gate ledger & shared .githooks kit v1.0.0 verifier.

Turns "the gate was green" into a locally verifiable fact and enforces shared
`.githooks` kit parity and checksum integrity across GroepOnline repositories:

* `.githooks/pre-commit` runs staged secret scanning, whitespace checks,
  staged token-limit checks, and the repository's canonical local merge gate,
  then records a stamp for the exact staged tree.
* `.githooks/commit-msg` validates conventional commit format.
* `.githooks/pre-push` refuses to push any commit whose tree has no stamp and
  refuses a push from a dirty worktree/index.
* `self-test` verifies hook wiring, executable `100755` git modes, absence of
  `.husky/`, and SHA-256 checksums of all managed files against `.githooks/kit.json`.

Commands:
  run           run the canonical local merge-gate and stamp the staged tree
  record        record a green gate run for the currently staged tree
  check         verify stamps for the commits a push would transfer
  status        human-readable local status (hooks, kit version, stamps, tip)
  gate-command  print the repository's canonical local merge-gate command
  self-test     wiring invariants & kit checksum drift verification
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEDGER_NAME = "chef-verify-gate.json"
LEDGER_VERSION = 1
MAX_ENTRIES = 200
ZERO_SHA = "0" * 40
DEFAULT_CANONICAL_GATE = "bash scripts/ci.sh"
DEFAULT_CI_SCRIPT = "scripts/ci.sh"
DEFAULT_WORKFLOW_FILE = ".github/workflows/validate.yml"
ALLOWED_GATE_COMMANDS: dict[str, tuple[str, ...]] = {
    "bash scripts/ci.sh": ("bash", "scripts/ci.sh"),
    "bash scripts/ci-local.sh": ("bash", "scripts/ci-local.sh"),
}
REF_LINE_PARTS = 4


class GateError(RuntimeError):
    """A gate verification problem that must stop the operation."""


# ----------------------------------------------------------------------- config


def load_repo_config(root: Path | None = None) -> dict:
    base = root or ROOT
    cfg_path = base / ".githooks" / "repo.json"
    if not cfg_path.exists():
        return {}
    try:
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise GateError(f"cannot read .githooks/repo.json: {exc}") from exc
    if not isinstance(data, dict):
        raise GateError(".githooks/repo.json must be a JSON object")
    return data


def canonical_gate(root: Path | None = None) -> str:
    cfg = load_repo_config(root)
    gate = cfg.get("gate_command")
    if isinstance(gate, str) and gate.strip():
        return gate.strip()
    return DEFAULT_CANONICAL_GATE


def ci_script_rel(root: Path | None = None) -> str:
    cfg = load_repo_config(root)
    val = cfg.get("ci_script")
    if isinstance(val, str) and val.strip():
        return val.strip()
    return DEFAULT_CI_SCRIPT


def workflow_file_rel(root: Path | None = None) -> str:
    cfg = load_repo_config(root)
    val = cfg.get("workflow_file")
    if isinstance(val, str) and val.strip():
        return val.strip()
    return DEFAULT_WORKFLOW_FILE


# --------------------------------------------------------------------------- git


def git(*args: str, cwd: Path | None = None, stdin: str | None = None) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd or ROOT),
        input=stdin,
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip().splitlines()
        first = detail[0] if detail else f"git {' '.join(args)} failed"
        raise GateError(first)
    return proc.stdout.strip()


def git_optional(*args: str, cwd: Path | None = None) -> str | None:
    try:
        return git(*args, cwd=cwd)
    except GateError:
        return None


def require_git_repo(cwd: Path | None = None) -> None:
    if git_optional("rev-parse", "--git-dir", cwd=cwd) is None:
        raise GateError(f"not a git repository: {cwd or ROOT}")


# ------------------------------------------------------------------------ ledger


def ledger_path(cwd: Path | None = None) -> Path:
    git_dir = git("rev-parse", "--absolute-git-dir", cwd=cwd)
    return Path(git_dir) / LEDGER_NAME


def load_ledger(path: Path) -> dict:
    if not path.exists():
        return {"version": LEDGER_VERSION, "entries": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:  # corrupt ledger must fail closed
        raise GateError(f"gate ledger is unreadable ({path.name}: {exc})") from exc
    if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
        raise GateError(f"gate ledger has an unexpected shape ({path.name})")
    data.setdefault("version", LEDGER_VERSION)
    return data


def save_ledger(path: Path, ledger: dict) -> None:
    entries = ledger["entries"][-MAX_ENTRIES:]
    payload = {"version": LEDGER_VERSION, "entries": entries}
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    tmp.replace(path)


def stamped_trees(ledger: dict) -> set[str]:
    trees = set()
    for entry in ledger["entries"]:
        if isinstance(entry, dict) and isinstance(entry.get("tree"), str):
            trees.add(entry["tree"])
    return trees


# --------------------------------------------------------------------- evidence


def head_sha(cwd: Path | None = None) -> str | None:
    return git_optional("rev-parse", "--verify", "HEAD", cwd=cwd)


def staged_tree(cwd: Path | None = None) -> str:
    """The tree the next commit will have; this is what the gate must cover."""
    return git("write-tree", cwd=cwd)


def dirty_paths(cwd: Path | None = None, limit: int = 12) -> list[str]:
    out = git("status", "--porcelain=v1", "-uall", cwd=cwd)
    lines = [line for line in out.splitlines() if line.strip()]
    return lines[:limit] + ([f"... and {len(lines) - limit} more"] if len(lines) > limit else [])


def unstaged_paths(cwd: Path | None = None, limit: int = 12) -> list[str]:
    """Tracked files whose worktree content differs from the index."""
    out = git("diff", "--name-only", cwd=cwd)
    lines = [line for line in out.splitlines() if line.strip()]
    return lines[:limit] + ([f"... and {len(lines) - limit} more"] if len(lines) > limit else [])


def bypass_requested() -> bool:
    return os.environ.get("CHEF_VERIFY_PUSH", "").strip().lower() in {"off", "0", "no", "skip"}


REMEDIATION = """verify-gate: how to get a verifiable push
  1. bash scripts/verify_gate.sh          # run the merge-gate, stamp the staged tree
  2. git commit -am "<message>"          # the pre-commit hook re-runs the gate and stamps
  3. git push                            # retry; unverified commits are refused
Escape hatch (CI still enforces the gate): git push --no-verify  |  CHEF_VERIFY_PUSH=off git push"""


# ----------------------------------------------------------------------- record


def cmd_record(args: argparse.Namespace) -> int:
    require_git_repo()
    path = ledger_path()
    expected_gate = canonical_gate()
    gate = args.gate or expected_gate
    if gate != expected_gate:
        raise GateError(
            f"refusing to record a non-canonical gate command: {gate!r}\n"
            f"  expected: {expected_gate}"
        )
    if git_optional("diff", "--quiet") is None:
        pending = ", ".join(unstaged_paths()) or "unknown path"
        raise GateError(
            "the worktree differs from the index, so the staged tree is not the "
            "content this gate run covered.\n"
            f"  unstaged: {pending}\n"
            "  fix: git add -A   (or: git stash push --keep-index)  and rerun the gate"
        )
    tree = staged_tree()
    ledger = load_ledger(path)
    entries = [e for e in ledger["entries"] if not (isinstance(e, dict) and e.get("tree") == tree)]
    entries.append(
        {
            "tree": tree,
            "head": head_sha(),
            "gate": gate,
            "python": ".".join(str(part) for part in sys.version_info[:3]),
            "cwd": str(ROOT),
            "recorded_at": utc_now(),
        }
    )
    ledger["entries"] = entries[-MAX_ENTRIES:]
    save_ledger(path, ledger)
    print(f"verify-gate: stamped tree {tree[:12]} for gate '{gate}'")
    return 0


def utc_now() -> str:
    import datetime

    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


# ------------------------------------------------------------------------ check


def parse_ref_lines(raw: str) -> list[tuple[str, str, str, str]]:
    updates: list[tuple[str, str, str, str]] = []
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue  # git terminates the ref list with a blank line
        parts = line.split()
        if len(parts) != REF_LINE_PARTS:
            raise GateError(f"unparsable pre-push ref line: {line!r}")
        local_ref, local_sha, remote_ref, remote_sha = parts
        if local_sha == ZERO_SHA:
            continue  # deletion: no content leaves the remote
        updates.append((local_ref, local_sha, remote_ref, remote_sha))
    return updates


def destination_heads(remote_url: str | None) -> list[str] | None:
    if not remote_url:
        return None
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        proc = subprocess.run(
            ["git", "ls-remote", "--heads", "--", remote_url],
            cwd=str(ROOT), capture_output=True, text=True, env=env, timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise GateError("cannot verify current destination refs; refusing the push") from exc
    if proc.returncode:
        raise GateError("cannot verify current destination refs; refusing the push")
    heads: list[str] = []
    for line in proc.stdout.splitlines():
        fields = line.split()
        if len(fields) != 2 or not fields[1].startswith("refs/heads/"):
            raise GateError("unexpected destination refs; refusing the push")
        sha = fields[0]
        if len(sha) not in (40, 64) or any(ch not in "0123456789abcdef" for ch in sha):
            raise GateError("malformed destination ref SHA; refusing the push")
        if git_optional("cat-file", "-e", f"{sha}^{{commit}}") is not None:
            heads.append(sha)
    return list(dict.fromkeys(heads))


MAX_UNPUSHED = 200


def unpushed_commits(
    local_ref: str, remote_ref: str, local_sha: str, remote_sha: str,
    known_destination_heads: list[str] | None,
) -> list[str]:
    exclusions: list[str] = []
    if remote_sha and remote_sha != ZERO_SHA:
        exclusions.append(f"^{remote_sha}")
    if known_destination_heads is not None:
        exclusions.extend(f"^{sha}" for sha in known_destination_heads if sha != remote_sha)
    if not exclusions and known_destination_heads is None:
        raise GateError(
            f"cannot verify push destination for {local_ref}: use the installed "
            "pre-push hook (which provides the actual remote URL)"
        )
    commits_raw = git("rev-list", f"--max-count={MAX_UNPUSHED + 1}", local_sha, *exclusions)
    commits = [line for line in commits_raw.splitlines() if line]
    if len(commits) > MAX_UNPUSHED:
        raise GateError(
            f"more than {MAX_UNPUSHED} commits need verification; "
            "refusing an unbounded or unverified push"
        )
    return commits


def cmd_check(args: argparse.Namespace) -> int:
    require_git_repo()
    if bypass_requested():
        print("verify-gate: bypassed via CHEF_VERIFY_PUSH; the remote merge-gate still applies")
        return 0
    if args.refs:
        raw = "\n".join(args.refs)
    else:
        if sys.stdin.isatty():
            raise GateError(
                "check reads git's pre-push ref lines from stdin; run it through 'git push', "
                "or pass them with --refs '<local ref> <sha> <remote ref> <sha>'"
            )
        raw = sys.stdin.read()
    updates = parse_ref_lines(raw)
    if not updates:
        return 0

    problems: list[str] = []

    dirty = dirty_paths()
    if dirty:
        problems.append(
            "the worktree or index is not clean, so some content is not covered by any gate run:\n    "
            + "\n    ".join(dirty)
        )

    ledger = load_ledger(ledger_path())
    stamped = stamped_trees(ledger)
    unverified: list[str] = []
    transferred = 0
    known_heads = destination_heads(args.remote_url)
    for local_ref, local_sha, remote_ref, remote_sha in updates:
        commits = unpushed_commits(local_ref, remote_ref, local_sha, remote_sha, known_heads)
        transferred += len(commits)
        for commit in commits:
            tree = git("rev-parse", f"{commit}^{{tree}}")
            if tree not in stamped:
                subject = git_optional("log", "-1", "--format=%s", commit) or ""
                unverified.append(f"{commit[:12]} ({subject})")
    if unverified:
        problems.append(
            f"{len(unverified)} commit(s) have no green-gate stamp for their exact tree:\n    "
            + "\n    ".join(unverified)
        )

    if problems:
        print("verify-gate: refused to push", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        print(f"\n{REMEDIATION}", file=sys.stderr)
        return 1

    print(f"verify-gate: {len(updates)} ref update(s), {transferred} commit(s), all trees stamped green")
    return 0


# ----------------------------------------------------------------------- status


def cmd_status(_args: argparse.Namespace) -> int:
    require_git_repo()
    hooks_path = git_optional("config", "--get", "core.hooksPath")
    ledger = load_ledger(ledger_path())
    stamped = stamped_trees(ledger)
    tip_tree = git_optional("rev-parse", "HEAD^{tree}")
    kit_file = ROOT / ".githooks" / "kit.json"
    kit_version = "untracked"
    if kit_file.exists():
        try:
            kit_version = str(json.loads(kit_file.read_text(encoding="utf-8")).get("version", "unknown"))
        except (OSError, ValueError):
            kit_version = "invalid"
    gate = canonical_gate()
    print(f"verify-gate: repo            {ROOT}")
    print(f"verify-gate: kit version     {kit_version}")
    print(f"verify-gate: canonical gate  {gate}")
    hooks_inactive = not hooks_path or hooks_path == "/dev/null"
    hooks_display = f"{hooks_path or '<unset>'} (hooks inactive: bash scripts/install-hooks.sh)" if hooks_inactive else hooks_path
    print(f"verify-gate: core.hooksPath  {hooks_display}")
    print(f"verify-gate: stamps recorded {len(ledger['entries'])} (tree {tip_tree[:12] if tip_tree else '-'} "
          f"{'stamped' if tip_tree in stamped else 'not stamped'})")
    if not stamped:
        print(f"verify-gate: run '{gate}' via 'bash scripts/verify_gate.sh' to create one")
    return 0


def cmd_gate_command(_args: argparse.Namespace) -> int:
    print(canonical_gate())
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    gate = canonical_gate()
    argv = ALLOWED_GATE_COMMANDS.get(gate)
    if argv is None:
        allowed = ", ".join(sorted(ALLOWED_GATE_COMMANDS))
        raise GateError(
            f"canonical gate command {gate!r} is not in the allowlist ({allowed})"
        )
    try:
        proc = subprocess.run(list(argv), cwd=str(ROOT), shell=False, check=False)
    except OSError as exc:
        raise GateError(f"cannot execute canonical gate command {gate!r}: {exc}") from exc
    if proc.returncode != 0:
        return proc.returncode
    if getattr(args, "no_record", False):
        return 0
    return cmd_record(argparse.Namespace(gate=gate))


# -------------------------------------------------------------------- self-test


def _mode_is_executable(path: Path) -> bool:
    git_mode = git_optional("ls-files", "-s", "--", str(path.relative_to(ROOT)))
    if not git_mode:
        return False
    return git_mode.split()[0].endswith("755")


def _non_comment_lines(text: str) -> str:
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


def _mentions(text: str, *needles: str) -> bool:
    """Match shell snippets regardless of how paths and subcommands are quoted."""
    squashed = text.replace('"', "").replace("'", "")
    return all(needle in squashed for needle in needles)


def _sha256_lf(path: Path) -> str:
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    return hashlib.sha256(raw).hexdigest()


def cmd_self_test(_args: argparse.Namespace) -> int:
    """Wiring invariants & shared .githooks kit checksum verification."""
    failures: list[str] = []

    def expect(condition: bool, message: str) -> None:
        if not condition:
            failures.append(message)

    pre_commit = ROOT / ".githooks" / "pre-commit"
    pre_push = ROOT / ".githooks" / "pre-push"
    commit_msg = ROOT / ".githooks" / "commit-msg"
    kit_manifest = ROOT / ".githooks" / "kit.json"
    repo_config = ROOT / ".githooks" / "repo.json"
    wrapper = ROOT / "scripts" / "verify_gate.sh"
    installer = ROOT / "scripts" / "install-hooks.sh"
    secret_scanner = ROOT / "scripts" / "scan-staged-secrets.sh"
    commit_checker = ROOT / "scripts" / "check-conventional-commit.sh"
    token_checker = ROOT / "scripts" / "check_staged_token_limits.py"
    tracked_secret_scanner = ROOT / "scripts" / "scan_secrets.py"
    ci_rel = ci_script_rel()
    workflow_rel = workflow_file_rel()
    ci = ROOT / ci_rel
    workflow = ROOT / workflow_rel
    reusable_wf = ROOT / ".github" / "workflows" / "verify-githooks-kit.yml"

    required_files = (
        pre_commit, pre_push, commit_msg, kit_manifest, repo_config,
        wrapper, installer, secret_scanner, commit_checker,
        token_checker, tracked_secret_scanner, ci, workflow,
    )
    for path in required_files:
        expect(path.exists(), f"missing required file: {path.relative_to(ROOT)}")
    if failures:
        for failure in failures:
            print(f"verify-gate: {failure}", file=sys.stderr)
        return 1

    commit_text = pre_commit.read_text(encoding="utf-8")
    push_text = pre_push.read_text(encoding="utf-8")
    commit_msg_text = commit_msg.read_text(encoding="utf-8")
    wrapper_text = wrapper.read_text(encoding="utf-8")
    installer_text = installer.read_text(encoding="utf-8")
    ci_text = ci.read_text(encoding="utf-8")
    workflow_text = workflow.read_text(encoding="utf-8")
    reusable_text = reusable_wf.read_text(encoding="utf-8") if reusable_wf.exists() else ""

    expect(_mentions(commit_text, "scan-staged-secrets.sh"),
           "pre-commit must run scripts/scan-staged-secrets.sh")
    expect(_mentions(commit_text, "git diff --cached --check"),
           "pre-commit must run git diff --cached --check")
    expect(_mentions(commit_text, "check_staged_token_limits.py"),
           "pre-commit must run scripts/check_staged_token_limits.py")
    commit_code = _non_comment_lines(commit_text)
    expect(
        _mentions(commit_code, "verify_gate.py run") or _mentions(commit_code, ci_rel),
        f"pre-commit must resolve and run the canonical merge-gate ({ci_rel})",
    )
    expect(_mentions(commit_code, "verify_gate.py record"),
           "pre-commit must stamp the staged tree after a green gate")
    expect(_mentions(_non_comment_lines(push_text), "verify_gate.py", "check"),
           "pre-push must verify stamps through scripts/verify_gate.py")
    expect(_mentions(commit_msg_text, "check-conventional-commit.sh"),
           "commit-msg must validate conventional commits via scripts/check-conventional-commit.sh")
    expect(_mentions(wrapper_text, "verify_gate.py", "run"),
           "scripts/verify_gate.sh must run the gate and record a stamp")
    expect(_mentions(installer_text, "core.hooksPath") and "pre-push" in installer_text,
           "scripts/install-hooks.sh must activate tracked .githooks")
    expect(_mentions(ci_text, "verify_gate.py self-test"),
           f"{ci_rel} must run scripts/verify_gate.py self-test")
    wf_has_self_test = _mentions(workflow_text, "verify_gate.py self-test") or (
        "verify-githooks-kit.yml" in workflow_text and _mentions(reusable_text, "verify_gate.py self-test")
    )
    expect(wf_has_self_test,
           f"{workflow_rel} must run scripts/verify_gate.py self-test (directly or via verify-githooks-kit.yml)")

    # Verify no .husky/ files remain tracked.
    husky_tracked = git_optional("ls-files", "--", ".husky")
    expect(not husky_tracked, f"legacy .husky/ files must be removed: {husky_tracked}")

    # Verify executable git mode (100755) on tracked hooks & scripts.
    exec_files = (
        pre_commit, pre_push, commit_msg, wrapper, installer,
        secret_scanner, commit_checker,
    )
    for path in exec_files:
        rel = str(path.relative_to(ROOT))
        tracked = git_optional("ls-files", "-s", "--", rel)
        expect(bool(tracked), f"{rel} is untracked; git add it with mode 100755")
        expect(_mode_is_executable(path), f"{rel} must be tracked executable (100755)")

    # Verify managed hook files match pinned .githooks/kit.json checksums.
    try:
        kit_data = json.loads(kit_manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        failures.append(f"invalid .githooks/kit.json: {exc}")
        kit_data = {}
    managed = kit_data.get("managed_files") if isinstance(kit_data, dict) else None
    expect(isinstance(kit_data.get("version"), str) and bool(kit_data.get("version")),
           ".githooks/kit.json must declare a pinned version")
    expect(isinstance(managed, dict) and len(managed) >= 9,
           ".githooks/kit.json must list managed_files checksums")
    if isinstance(managed, dict):
        for rel_path, expected_sha in sorted(managed.items()):
            target = ROOT / rel_path
            if not target.exists():
                failures.append(f"kit drift: missing managed file {rel_path}")
                continue
            actual_sha = _sha256_lf(target)
            if actual_sha != expected_sha:
                failures.append(
                    f"kit drift: {rel_path} checksum mismatch "
                    f"(expected {str(expected_sha)[:12]}, got {actual_sha[:12]})"
                )

    ledger_name = LEDGER_NAME
    for text, label in ((commit_text, "pre-commit"), (push_text, "pre-push"), (wrapper_text, "verify_gate.sh")):
        expect(ledger_name not in text,
               f"{label} must not hardcode the ledger name; scripts/verify_gate.py owns it")

    if failures:
        for failure in failures:
            print(f"verify-gate: {failure}", file=sys.stderr)
        print("verify-gate: gate wiring is inconsistent", file=sys.stderr)
        return 1
    print(f"verify-gate: hooks, gate wiring, kit v{kit_data.get('version')} checksums and CI parity consistent")
    return 0


# ------------------------------------------------------------------------- main


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="verify_gate.py",
        description="Record and verify green merge-gate evidence per tree.",
    )
    sub = parser.add_subparsers(dest="command")

    run_cmd = sub.add_parser("run", help="run the canonical local merge-gate and stamp the staged tree on success")
    run_cmd.add_argument(
        "--no-record",
        action="store_true",
        help="run the canonical merge-gate without recording a tree stamp",
    )
    run_cmd.set_defaults(func=cmd_run)

    record = sub.add_parser("record", help="stamp the currently staged tree after a green gate run")
    record.add_argument("--gate", default=None, help="gate command that produced the stamp")
    record.set_defaults(func=cmd_record)

    check = sub.add_parser("check", help="verify stamps for the commits a push would transfer")
    check.add_argument("--remote-url", help="actual push destination URL passed as $2 by Git pre-push")
    check.add_argument("--refs", nargs="*", help="pre-push ref lines; read from stdin when omitted")
    check.set_defaults(func=cmd_check)

    status = sub.add_parser("status", help="show hook activation and stamp state")
    status.set_defaults(func=cmd_status)

    gate_cmd = sub.add_parser("gate-command", help="print canonical local merge-gate command")
    gate_cmd.set_defaults(func=cmd_gate_command)

    self_test = sub.add_parser("self-test", help="assert hook, wrapper, kit checksums and CI wiring")
    self_test.set_defaults(func=cmd_self_test)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_usage(sys.stderr)
        print("verify-gate: a subcommand is required", file=sys.stderr)
        return 2
    try:
        return args.func(args)
    except GateError as exc:
        print(f"verify-gate: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
