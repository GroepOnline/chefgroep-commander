#!/usr/bin/env python3
"""Shared config-driven verify-gate ledger (`.verify-gate.json`, per-worktree `chef-verify-gate.json`).

Commands: record, check, status, self-test.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime
import hashlib
import json
import os
import re
import secrets
import shlex
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Mapping
from pathlib import Path

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX fallback
    fcntl = None  # type: ignore[assignment]

try:
    import msvcrt
except ImportError:  # pragma: no cover - POSIX fallback
    msvcrt = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parents[1]
VERIFY_GATE_VERSION = "2.1.0"
CI_LOCAL_SKIP_PREFIX = "CI_LOCAL_SKIP_"
_FALSY_SKIP_VALUES = frozenset({"", "0", "false", "no"})
MANIFEST_NAME = ".verify-gate.json"
MANIFEST_VERSION = 1
LEDGER_NAME = "chef-verify-gate.json"
LEDGER_VERSION = 1
LOCK_TIMEOUT_SECONDS = 30.0
LOCK_STALE_SECONDS = 60.0
MAX_ENTRIES = 200
MAX_UNPUSHED = 200
ZERO_SHA = "0" * 40
REF_LINE_PARTS = 4
VALID_HOOK_DIRS = (".githooks", ".husky")
VALID_STAMP_MODES = ("pre-commit", "wrapper")
VALID_STAGED_CHECKS = ("standard", "chefgroep-staged-gates")
DEFAULT_CANONICAL_GATE = "bash scripts/ci.sh"
DEFAULT_CI_SCRIPT = "scripts/ci.sh"
DEFAULT_WORKFLOW_FILE = ".github/workflows/validate.yml"
ALLOWED_GATE_COMMANDS: dict[str, tuple[str, ...]] = {
    "bash scripts/ci.sh": ("bash", "scripts/ci.sh"),
    "bash scripts/ci-local.sh": ("bash", "scripts/ci-local.sh"),
}

DEFAULT_MANIFEST = {
    "version": MANIFEST_VERSION,
    "verifier_version": VERIFY_GATE_VERSION,
    "verifier_sha256": None,
    "canonical_gate": "bash scripts/ci.sh",
    "hook_dir": ".githooks",
    "stamp_mode": "pre-commit",
    "wrapper": "scripts/verify_gate.sh",
    "installer": "scripts/install-hooks.sh",
    "ci_scripts": ["scripts/ci.sh"],
    "ci_workflows": [".github/workflows/validate.yml"],
    "pre_commit_gate_needle": "scripts/ci.sh",
    "wrapper_gate_needle": "scripts/ci.sh",
}


class GateError(RuntimeError):
    """A gate verification problem that must stop the operation."""


# --- manifest


def verifier_sha256() -> str:
    return _sha256_lf(Path(__file__).resolve())


def _is_hex_sha256(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(ch in "0123456789abcdef" for ch in value)


def load_manifest(manifest_path: Path | None = None, *, require_file: bool = False) -> dict:
    path = manifest_path or (ROOT / MANIFEST_NAME)
    if not path.exists():
        if require_file or manifest_path is not None:
            raise GateError(f"missing required gate manifest: {path.relative_to(ROOT) if path.is_relative_to(ROOT) else path}")
        return dict(DEFAULT_MANIFEST)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise GateError(f"gate manifest is unreadable ({path.name}: {exc})") from exc
    if not isinstance(data, dict):
        raise GateError(f"gate manifest must be a JSON object ({path.name})")
    if data.get("version") != MANIFEST_VERSION:
        raise GateError(f"unsupported gate manifest version: {data.get('version')!r} (expected {MANIFEST_VERSION})")

    canonical_gate = data.get("canonical_gate")
    if not isinstance(canonical_gate, str) or not canonical_gate.strip():
        raise GateError("gate manifest must declare a non-empty 'canonical_gate'")
    canonical_gate = canonical_gate.strip()

    hook_dir = data.get("hook_dir")
    if hook_dir not in VALID_HOOK_DIRS:
        raise GateError(f"gate manifest 'hook_dir' must be one of {VALID_HOOK_DIRS}, got {hook_dir!r}")

    stamp_mode = data.get("stamp_mode")
    if stamp_mode not in VALID_STAMP_MODES:
        raise GateError(f"gate manifest 'stamp_mode' must be one of {VALID_STAMP_MODES}, got {stamp_mode!r}")

    wrapper = data.get("wrapper")
    if not isinstance(wrapper, str) or not wrapper.strip():
        raise GateError("gate manifest must declare a non-empty 'wrapper'")

    installer = data.get("installer")
    if installer is not None and (not isinstance(installer, str) or not installer.strip()):
        raise GateError("gate manifest 'installer' must be a non-empty string or null")

    ci_scripts = data.get("ci_scripts", [])
    if not isinstance(ci_scripts, list) or not all(isinstance(p, str) and p.strip() for p in ci_scripts):
        raise GateError("gate manifest 'ci_scripts' must be a list of file paths")

    ci_workflows = data.get("ci_workflows")
    if not isinstance(ci_workflows, list) or not ci_workflows or not all(isinstance(p, str) and p.strip() for p in ci_workflows):
        raise GateError("gate manifest 'ci_workflows' must be a non-empty list of workflow paths")

    v_ver = data.get("verifier_version")
    if not isinstance(v_ver, str) or not v_ver.strip():
        raise GateError("gate manifest must declare a non-empty 'verifier_version'")

    v_sha = data.get("verifier_sha256")
    if v_sha is not None and not _is_hex_sha256(v_sha):
        raise GateError("gate manifest 'verifier_sha256' must be a 64-char lowercase hex SHA-256")

    for needle_key in ("pre_commit_gate_needle", "wrapper_gate_needle"):
        if needle_key in data:
            needle = data[needle_key]
            if not isinstance(needle, str) or not needle.strip():
                raise GateError(f"gate manifest {needle_key!r} must be a non-empty string")

    if "staged_checks" in data and data["staged_checks"] is not None:
        staged_checks = data["staged_checks"]
        if staged_checks not in VALID_STAGED_CHECKS:
            raise GateError(
                f"gate manifest 'staged_checks' must be one of {VALID_STAGED_CHECKS}, got {staged_checks!r}"
            )

    normalized = dict(data)
    normalized["canonical_gate"] = canonical_gate
    normalized["ci_scripts"] = list(ci_scripts)
    normalized["ci_workflows"] = list(ci_workflows)
    normalized.setdefault("pre_commit_gate_needle", canonical_gate)
    normalized.setdefault("wrapper_gate_needle", canonical_gate)
    return normalized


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


def canonical_gate(
    root: Path | None = None,
    manifest_path: Path | None = None,
) -> str:
    if manifest_path is not None:
        return load_manifest(manifest_path, require_file=True)["canonical_gate"].strip()
    base = root or ROOT
    default_manifest = base / MANIFEST_NAME
    if default_manifest.exists():
        return load_manifest(default_manifest)["canonical_gate"].strip()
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


def _sha256_lf(path: Path) -> str:
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    return hashlib.sha256(raw).hexdigest()


# --- git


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
    return proc.stdout.rstrip("\r\n")


def git_optional(*args: str, cwd: Path | None = None) -> str | None:
    try:
        return git(*args, cwd=cwd)
    except GateError:
        return None


def require_git_repo(cwd: Path | None = None) -> None:
    if git_optional("rev-parse", "--git-dir", cwd=cwd) is None:
        raise GateError(f"not a git repository: {cwd or ROOT}")


# --- ledger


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


def _process_start_id(pid: int) -> str | None:
    """Return an OS process-instance start identifier for `pid`, or None if unavailable."""
    if pid <= 0:
        return None
    proc_stat = Path(f"/proc/{pid}/stat")
    if proc_stat.exists():
        try:
            raw = proc_stat.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return None
        rparen = raw.rfind(")")
        if rparen == -1:
            return None
        fields = raw[rparen + 2 :].split()
        if len(fields) <= 19 or fields[0] == "Z":
            return None
        return f"proc:{fields[19]}"
    if os.name == "posix":
        try:
            proc = subprocess.run(
                ["ps", "-o", "lstart=", "-p", str(pid)],
                capture_output=True,
                text=True,
                timeout=2,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        if proc.returncode == 0 and proc.stdout.strip():
            return f"ps:{proc.stdout.strip()}"
    return None


def _pid_is_alive(pid: int) -> bool:
    """Return True if a process with `pid` appears to be running."""
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return True
    proc_stat = Path(f"/proc/{pid}/stat")
    if proc_stat.exists():
        try:
            raw = proc_stat.read_text(encoding="utf-8", errors="replace")
            rparen = raw.rfind(")")
            if rparen != -1:
                fields = raw[rparen + 2 :].split()
                if fields and fields[0] == "Z":
                    return False
        except OSError:
            return False
    return True


def _read_lock_owner(lock_path: Path) -> tuple[int | None, str | None, str | None]:
    """Read `(pid, token, proc_start)` metadata from a fallback lockfile."""
    try:
        raw = lock_path.read_text(encoding="utf-8").strip()
    except OSError:
        return None, None, None
    if not raw:
        return None, None, None
    try:
        payload = json.loads(raw)
    except ValueError:
        if raw.isdigit():
            return int(raw), None, None
        return None, None, None
    if not isinstance(payload, dict):
        return None, None, None
    pid = payload.get("pid")
    token = payload.get("token")
    proc_start = payload.get("proc_start")
    parsed_pid = pid if isinstance(pid, int) and not isinstance(pid, bool) else None
    parsed_token = token if isinstance(token, str) and token else None
    parsed_start = proc_start if isinstance(proc_start, str) and proc_start else None
    return parsed_pid, parsed_token, parsed_start


def _lock_identity(lock_path: Path) -> tuple[int, int, float] | None:
    """Return `(st_dev, st_ino, st_mtime)` for `lock_path`, or None if absent."""
    try:
        st = lock_path.stat()
    except FileNotFoundError:
        return None
    return (st.st_dev, st.st_ino, st.st_mtime)


def _is_stale_lock(lock_path: Path, mtime: float) -> bool:
    """Return True when the lockfile is aged AND its recorded owner is no longer alive."""
    age = time.time() - mtime
    if age < LOCK_STALE_SECONDS:
        return False
    pid, _token, recorded_start = _read_lock_owner(lock_path)
    if pid is None or not _pid_is_alive(pid):
        return True
    if recorded_start is not None:
        current_start = _process_start_id(pid)
        if current_start is not None:
            return current_start != recorded_start
    return False


def _create_exclusive_lock(lock_path: Path, token: str) -> tuple[int, int] | None:
    """Atomically create `lock_path` with owner metadata; return `(dev, ino)` or None."""
    pid = os.getpid()
    metadata: dict[str, object] = {"pid": pid, "token": token}
    proc_start = _process_start_id(pid)
    if proc_start is not None:
        metadata["proc_start"] = proc_start
    payload = f"{json.dumps(metadata, sort_keys=True)}\n"
    try:
        fd = os.open(str(lock_path), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        return None
    except OSError as exc:
        raise GateError(f"could not create lock {lock_path}: {exc}") from exc
    try:
        os.write(fd, payload.encode("utf-8"))
        os.fsync(fd)
        st = os.fstat(fd)
        return (st.st_dev, st.st_ino)
    finally:
        os.close(fd)


def _release_owned_lock(
    lock_path: Path,
    owned_dev: int,
    owned_ino: int,
    owned_token: str | None,
) -> None:
    """Unlink `lock_path` only if its inode and owner token still match ours."""
    current = _lock_identity(lock_path)
    if current is None:
        return
    cur_dev, cur_ino, _cur_mtime = current
    if (cur_dev, cur_ino) != (owned_dev, owned_ino):
        return
    _cur_pid, cur_token, _cur_start = _read_lock_owner(lock_path)
    if cur_token != owned_token:
        return
    try:
        lock_path.unlink(missing_ok=True)
    except OSError as exc:
        print(
            f"verify-gate: warning: failed to remove lock file {lock_path}: {exc}",
            file=sys.stderr,
        )


def _reap_stale_lockfile(
    lock_path: Path,
    expected_dev: int,
    expected_ino: int,
    expected_token: str | None,
    reap_token: str,
) -> bool:
    """Atomically move a verified-stale lockfile to a unique tombstone and unlink it.

    Returns True when `lock_path` is already absent or was atomically reaped by
    this caller, and False when another process replaced or owns it.
    """
    current = _lock_identity(lock_path)
    if current is None:
        return True
    cur_dev, cur_ino, cur_mtime = current
    if (cur_dev, cur_ino) != (expected_dev, expected_ino):
        return False
    _cur_pid, cur_token, _cur_start = _read_lock_owner(lock_path)
    if cur_token != expected_token:
        return False
    if not _is_stale_lock(lock_path, cur_mtime):
        return False
    tombstone = lock_path.with_name(f"{lock_path.name}.reap.{reap_token}")
    try:
        os.rename(lock_path, tombstone)
    except FileNotFoundError:
        return False
    except OSError as exc:
        print(
            f"verify-gate: warning: failed to rename stale lock file {lock_path}: {exc}",
            file=sys.stderr,
        )
        return False
    try:
        tombstone.unlink(missing_ok=True)
    except OSError as exc:
        print(
            f"verify-gate: warning: failed to remove tombstoned lock file {tombstone}: {exc}",
            file=sys.stderr,
        )
    return True


def _acquire_recovery_lock(
    recover_path: Path,
    recover_token: str,
) -> tuple[int, int] | None:
    """Acquire `recover_path`, atomically reclaiming a stale one if present."""
    recover_id = _create_exclusive_lock(recover_path, recover_token)
    if recover_id is not None:
        return recover_id
    current_recover = _lock_identity(recover_path)
    if current_recover is None or not _is_stale_lock(recover_path, current_recover[2]):
        return None
    rec_dev, rec_ino, _rec_mtime = current_recover
    _rec_pid, stale_recover_token, _rec_start = _read_lock_owner(recover_path)
    reclaim_path = recover_path.with_name(
        f"{recover_path.name}.{rec_dev}.{rec_ino}.reclaim"
    )
    reclaim_id = _create_exclusive_lock(reclaim_path, recover_token)
    if reclaim_id is None:
        stale_reclaim = _lock_identity(reclaim_path)
        if stale_reclaim is None or not _is_stale_lock(reclaim_path, stale_reclaim[2]):
            return None
        _rpid, stale_reclaim_token, _rstart = _read_lock_owner(reclaim_path)
        if not _reap_stale_lockfile(
            reclaim_path,
            stale_reclaim[0],
            stale_reclaim[1],
            stale_reclaim_token,
            recover_token,
        ):
            return None
        reclaim_id = _create_exclusive_lock(reclaim_path, recover_token)
        if reclaim_id is None:
            return None
    try:
        if not _reap_stale_lockfile(
            recover_path,
            rec_dev,
            rec_ino,
            stale_recover_token,
            recover_token,
        ):
            return None
        return _create_exclusive_lock(recover_path, recover_token)
    finally:
        _release_owned_lock(reclaim_path, reclaim_id[0], reclaim_id[1], recover_token)


def _try_recover_stale_lock(
    lock_path: Path,
    expected_dev: int,
    expected_ino: int,
    expected_token: str | None,
    new_token: str,
) -> tuple[int, int] | None:
    """Atomically recover a verified-stale lockfile using an exclusive recovery lock."""
    recover_path = lock_path.with_name(f"{lock_path.name}.recover")
    recover_token = secrets.token_hex(16)
    recover_id = _acquire_recovery_lock(recover_path, recover_token)
    if recover_id is None:
        return None
    try:
        if not _reap_stale_lockfile(
            lock_path,
            expected_dev,
            expected_ino,
            expected_token,
            new_token,
        ):
            return None
        return _create_exclusive_lock(lock_path, new_token)
    finally:
        _release_owned_lock(recover_path, recover_id[0], recover_id[1], recover_token)


def _acquire_msvcrt_lock(lock_file, lock_path: Path) -> None:
    deadline = time.monotonic() + LOCK_TIMEOUT_SECONDS
    while True:
        try:
            lock_file.seek(0)
            msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
            return
        except OSError as exc:
            if time.monotonic() >= deadline:
                raise GateError(
                    f"timed out waiting for gate ledger lock ({lock_path.name}): {exc}"
                ) from exc
            time.sleep(0.01)


def _try_acquire_exclusive_lock(lock_path: Path, owner_token: str) -> tuple[int, int] | None:
    owned_id = _create_exclusive_lock(lock_path, owner_token)
    if owned_id is not None:
        return owned_id
    identity = _lock_identity(lock_path)
    if identity is None:
        return None
    cur_dev, cur_ino, cur_mtime = identity
    if not _is_stale_lock(lock_path, cur_mtime):
        return None
    _cur_pid, cur_token, _cur_start = _read_lock_owner(lock_path)
    return _try_recover_stale_lock(lock_path, cur_dev, cur_ino, cur_token, owner_token)


def _acquire_exclusive_lockfile(lock_path: Path, owner_token: str) -> tuple[int, int]:
    deadline = time.monotonic() + LOCK_TIMEOUT_SECONDS
    while True:
        owned_id = _try_acquire_exclusive_lock(lock_path, owner_token)
        if owned_id is not None:
            return owned_id
        if time.monotonic() >= deadline:
            raise GateError(
                f"timed out waiting for gate ledger lock ({lock_path.name})"
            )
        time.sleep(0.01)


@contextlib.contextmanager
def ledger_lock(path: Path):
    """Serialize concurrent read-modify-write updates to the ledger file.

    Uses `fcntl.flock` on POSIX, `msvcrt.locking` on Windows, and falls back to
    an atomic `O_CREAT | O_EXCL` lockfile with owner verification and atomic
    stale-lock recovery when neither OS file-locking module is available.
    """
    lock_path = path.with_name(f"{path.name}.lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    if fcntl is not None:
        with lock_path.open("a+", encoding="utf-8") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        return

    if msvcrt is not None:
        with lock_path.open("a+b") as lock_file:
            _acquire_msvcrt_lock(lock_file, lock_path)
            try:
                yield
            finally:
                lock_file.seek(0)
                msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)
        return

    owner_token = secrets.token_hex(16)
    owned_id = _acquire_exclusive_lockfile(lock_path, owner_token)
    try:
        yield
    finally:
        _release_owned_lock(lock_path, owned_id[0], owned_id[1], owner_token)


def save_ledger(path: Path, ledger: dict) -> None:
    entries = ledger["entries"][-MAX_ENTRIES:]
    payload = {"version": LEDGER_VERSION, "entries": entries}
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(path.parent),
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_name = tmp_file.name
            tmp_file.write(json.dumps(payload, indent=2, sort_keys=True) + "\n")
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_name, path)
        tmp_name = None
    finally:
        if tmp_name is not None:
            try:
                os.unlink(tmp_name)
            except OSError as exc:
                print(
                    f"verify-gate: warning: failed to remove temporary ledger file {tmp_name}: {exc}",
                    file=sys.stderr,
                )


def stamped_trees(ledger: dict) -> set[str]:
    trees = set()
    for entry in ledger["entries"]:
        if isinstance(entry, dict) and isinstance(entry.get("tree"), str):
            trees.add(entry["tree"])
    return trees


# --- evidence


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


def format_remediation(manifest: dict) -> str:
    wrapper = manifest["wrapper"]
    canonical_gate = manifest["canonical_gate"]
    if manifest["stamp_mode"] == "pre-commit":
        return (
            "verify-gate: how to get a verifiable push\n"
            f"  1. bash {wrapper}          # run the merge-gate ({canonical_gate}), stamp the staged tree\n"
            "  2. git commit -am \"<message>\"          # the pre-commit hook re-runs the gate and stamps\n"
            "  3. git push                            # retry; unverified commits are refused\n"
            "Escape hatch (CI still enforces the gate): git push --no-verify  |  CHEF_VERIFY_PUSH=off git push"
        )
    return (
        "verify-gate: how to get a verifiable push\n"
        "  1. git add -A && git commit -m \"<message>\"  # ensure worktree and index are clean\n"
        f"  2. bash {wrapper}                           # run the merge-gate ({canonical_gate}) and stamp HEAD\n"
        "  3. git push                                 # retry; unverified commits are refused\n"
        "Escape hatch (CI still enforces the gate): git push --no-verify  |  CHEF_VERIFY_PUSH=off git push"
    )


def utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


# --- preflight skip guard


def active_ci_local_skip_vars(env: Mapping[str, str] | None = None) -> list[str]:
    """Return sorted active `CI_LOCAL_SKIP_*` variable names from the environment.

    Empty values and case-insensitive `0`, `false`, or `no` are treated as
    inactive; any other non-empty value is active.
    """
    source = os.environ if env is None else env
    active: list[str] = []
    for key, value in source.items():
        if not key.startswith(CI_LOCAL_SKIP_PREFIX):
            continue
        if value.strip().lower() not in _FALSY_SKIP_VALUES:
            active.append(key)
    return sorted(active)


def require_no_ci_local_skip_vars(action: str, env: Mapping[str, str] | None = None) -> None:
    """Fail closed when any `CI_LOCAL_SKIP_*` preflight skip variable is active."""
    active = active_ci_local_skip_vars(env)
    if not active:
        return
    names = ", ".join(active)
    unset_cmd = " ".join(active)
    raise GateError(
        f"refusing to {action} while preflight skip variable(s) are active: {names}\n"
        "  CI_LOCAL_SKIP_* flags are for direct laptop preflight only and cannot mint a green push stamp.\n"
        f"  fix: unset {unset_cmd} and rerun the gate, or run scripts/ci-local.sh directly for preflight."
    )


# --- record


def cmd_record(args: argparse.Namespace) -> int:
    require_no_ci_local_skip_vars("record a green-gate stamp")
    require_git_repo()
    manifest_arg = getattr(args, "manifest", None)
    manifest_path = Path(manifest_arg) if manifest_arg else None
    expected_gate = (
        canonical_gate(manifest_path=manifest_path) if manifest_path is not None else canonical_gate()
    )
    gate_cmd = args.gate.strip() if args.gate is not None else expected_gate

    path = ledger_path()
    # A stamp is only meaningful for the gate this repository defines. Without
    # this, `record --gate true` would mint evidence for a command that proves
    # nothing.
    if gate_cmd != expected_gate:
        raise GateError(
            f"refusing to record a non-canonical gate command: {gate_cmd!r}\n"
            f"  expected: {expected_gate}"
        )
    # The stamp certifies the tree the next commit will have (the index), but the
    # gate just ran against the worktree. If they differ (partial `git add`, or an
    # edit after staging) the stamped tree would be content no gate ever saw, so
    # refuse instead of certifying untested bytes.
    if git_optional("diff", "--quiet") is None:
        pending = ", ".join(unstaged_paths()) or "unknown path"
        raise GateError(
            "the worktree differs from the index, so the staged tree is not the "
            "content this gate run covered.\n"
            f"  unstaged: {pending}\n"
            "  fix: git add -A   (or: git stash push --keep-index)  and rerun the gate"
        )
    tree = staged_tree()
    head = head_sha()
    with ledger_lock(path):
        ledger = load_ledger(path)
        entries = [e for e in ledger["entries"] if not (isinstance(e, dict) and e.get("tree") == tree)]
        entries.append(
            {
                "tree": tree,
                "head": head,
                "gate": gate_cmd,
                "verifier_version": VERIFY_GATE_VERSION,
                "python": ".".join(str(part) for part in sys.version_info[:3]),
                "cwd": str(ROOT),
                "recorded_at": utc_now(),
            }
        )
        ledger["entries"] = entries[-MAX_ENTRIES:]
        save_ledger(path, ledger)
    print(f"verify-gate: stamped tree {tree[:12]} for gate '{gate_cmd}'")
    return 0


# --- check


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
    """Read refs from the actual push destination, never stale tracking refs.

    Git calls pre-push with the concrete destination URL in $2. A failed read
    must not silently mark commits verified; when no destination is available
    to a manual CLI check, fall back only to the pre-push remote_sha baseline.
    """
    if not remote_url:
        return None
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        proc = subprocess.run(
            ["git", "ls-remote", "--heads", "--", remote_url],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            env=env,
            timeout=15,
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
        # A remote-only object which this clone has not fetched cannot be
        # excluded from rev-list; ignoring it is safe and conservative.
        if git_optional("cat-file", "-e", f"{sha}^{{commit}}") is not None:
            heads.append(sha)
    return list(dict.fromkeys(heads))


def unpushed_commits(
    local_ref: str,
    remote_ref: str,
    local_sha: str,
    remote_sha: str,
    known_destination_heads: list[str] | None,
) -> list[str]:
    """Enumerate commits not present in the *verified* destination.

    The remote SHA from Git's pre-push input describes the updated branch;
    other exclusions are permitted only when observed at that same actual
    destination. Never trust refs/remotes/* as proof of remote content.
    """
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
    manifest = load_manifest(Path(args.manifest) if args.manifest else None)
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
        print(f"\n{format_remediation(manifest)}", file=sys.stderr)
        return 1

    print(f"verify-gate: {len(updates)} ref update(s), {transferred} commit(s), all trees stamped green")
    return 0


# --- status


def hooks_active(hooks_path: str | None, cwd: Path | None = None, hook_dir: str = ".githooks") -> bool:
    """Return True only when core.hooksPath resolves to this repo's configured hook_dir."""
    if not hooks_path:
        return False
    repo_root = Path(git_optional("rev-parse", "--show-toplevel", cwd=cwd) or (cwd or ROOT)).resolve()
    expected = (repo_root / hook_dir).resolve()
    configured = Path(hooks_path).expanduser()
    if not configured.is_absolute():
        configured = repo_root / configured
    try:
        resolved = configured.resolve()
    except OSError:
        return False
    if hook_dir == ".husky":
        return resolved == expected or expected in resolved.parents
    return resolved == expected


def _hooks_activation_status(manifest: dict, hooks_path: str | None) -> str:
    hook_dir = manifest["hook_dir"]
    if hooks_path and hooks_active(hooks_path, hook_dir=hook_dir):
        return hooks_path
    if hook_dir == ".husky":
        return f"{hooks_path or '<unset>'} (hooks inactive: run 'npm install' or 'npx husky')"
    installer = manifest.get("installer")
    hint = f"bash {installer}" if installer else f"git config core.hooksPath {hook_dir}"
    return f"{hooks_path or '<unset>'} (hooks inactive: {hint})"


def cmd_status(args: argparse.Namespace) -> int:
    require_git_repo()
    manifest = load_manifest(Path(args.manifest) if args.manifest else None)
    hooks_path = git_optional("config", "--get", "core.hooksPath")
    ledger = load_ledger(ledger_path())
    stamped = stamped_trees(ledger)
    tip_tree = git_optional("rev-parse", "HEAD^{tree}")
    print(f"verify-gate: repo            {ROOT}")
    print(f"verify-gate: verifier        v{VERIFY_GATE_VERSION} (mode={manifest['stamp_mode']}, hook_dir={manifest['hook_dir']})")
    kit_file = ROOT / ".githooks" / "kit.json"
    if kit_file.exists():
        try:
            kit_version = str(json.loads(kit_file.read_text(encoding="utf-8")).get("version", "unknown"))
        except (OSError, ValueError):
            kit_version = "invalid"
        print(f"verify-gate: kit version     {kit_version}")
    print(f"verify-gate: core.hooksPath  {_hooks_activation_status(manifest, hooks_path)}")
    print(
        f"verify-gate: stamps recorded {len(ledger['entries'])} (tree {tip_tree[:12] if tip_tree else '-'} "
        f"{'stamped' if tip_tree in stamped else 'not stamped'})"
    )
    if not stamped or (tip_tree and tip_tree not in stamped):
        print(f"verify-gate: run '{manifest['canonical_gate']}' via 'bash {manifest['wrapper']}' to create one")
    return 0


def cmd_gate_command(args: argparse.Namespace) -> int:
    manifest_arg = getattr(args, "manifest", None)
    manifest_path = Path(manifest_arg) if manifest_arg else None
    gate = canonical_gate(manifest_path=manifest_path) if manifest_path is not None else canonical_gate()
    print(gate)
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    require_no_ci_local_skip_vars("run canonical gate")
    manifest_arg = getattr(args, "manifest", None)
    manifest_path = Path(manifest_arg) if manifest_arg else None
    gate = canonical_gate(manifest_path=manifest_path) if manifest_path is not None else canonical_gate()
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
    return cmd_record(argparse.Namespace(manifest=manifest_arg, gate=gate))


# --- self-test


def _mode_is_executable(path: Path) -> bool:
    git_mode = git_optional("ls-files", "-s", "--", str(path.relative_to(ROOT)))
    if not git_mode:
        return False
    return git_mode.split()[0].endswith("755")


def _strip_shell_comment(line: str) -> str:
    """Strip an unquoted shell/YAML `#` comment from a single line.

    Respects single quotes, double quotes, and backslash escapes, and only
    treats `#` as starting a comment when it begins a token (at start of line
    or immediately following whitespace or a shell command separator).
    """
    out: list[str] = []
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(line):
        if escaped:
            out.append(ch)
            escaped = False
            continue
        if in_single:
            if ch == "'":
                in_single = False
            out.append(ch)
            continue
        if in_double:
            if ch == "\\":
                escaped = True
            elif ch == '"':
                in_double = False
            out.append(ch)
            continue
        if ch == "\\":
            escaped = True
            out.append(ch)
        elif ch == "'":
            in_single = True
            out.append(ch)
        elif ch == '"':
            in_double = True
            out.append(ch)
        elif ch == "#" and (idx == 0 or line[idx - 1] in " \t;&|()<>"):
            break
        else:
            out.append(ch)
    return "".join(out)


def _mentions(text: str, *needles: str, same_line: bool = True) -> bool:
    """Match shell snippets regardless of how paths and subcommands are quoted.

    Full-line and trailing inline `#` comments are stripped in a quote-aware
    manner so commented-out commands cannot satisfy static wiring checks.
    When `same_line` is True (the default), all needles must appear on the
    same active line so unrelated lines cannot satisfy a single command check.
    """
    if not needles or not all(isinstance(needle, str) and bool(needle.strip()) for needle in needles):
        return False
    active_lines = [
        _strip_shell_comment(line).replace('"', "").replace("'", "")
        for line in text.splitlines()
    ]
    if same_line:
        return any(all(needle in line for needle in needles) for line in active_lines)
    squashed = "\n".join(active_lines)
    return all(needle in squashed for needle in needles)


def _git_ls_files_z(root: Path, *pathspecs: str) -> list[str]:
    proc = subprocess.run(
        ["git", "ls-files", "-z", "--", *pathspecs],
        cwd=str(root),
        capture_output=True,
    )
    if proc.returncode != 0:
        return []
    return [
        entry
        for entry in proc.stdout.decode("utf-8", errors="surrogateescape").split("\0")
        if entry
    ]


def _gitattributes_missing_lf_rules(
    root: Path,
    hook_dir: str = ".githooks",
) -> list[str] | None:
    if not (root / ".gitattributes").exists() or not _git_ls_files_z(root, ".gitattributes"):
        return None
    probe_hook = f"{hook_dir}/__verify_gate_probe__"
    probe_sh = "__verify_gate_probe__.sh"
    probe_labels = {
        probe_hook: f"{hook_dir}/*",
        probe_sh: "*.sh",
    }

    candidates: list[str] = [probe_hook, probe_sh]
    seen: set[str] = set(candidates)

    for rel in _git_ls_files_z(root, f"{hook_dir}/*", "*.sh"):
        if rel not in seen:
            seen.add(rel)
            candidates.append(rel)

    for ga_rel in _git_ls_files_z(root, "**/.gitattributes"):
        parent = ga_rel.rsplit("/", 1)[0] if "/" in ga_rel else ""
        if parent:
            nested_probe = f"{parent}/__verify_gate_probe__.sh"
            if nested_probe not in seen:
                seen.add(nested_probe)
                candidates.append(nested_probe)
                probe_labels[nested_probe] = f"{parent}/*.sh"

    proc = subprocess.run(
        [
            "git",
            "-c",
            f"core.attributesfile={os.devnull}",
            "check-attr",
            "--cached",
            "--stdin",
            "-z",
            "text",
            "eol",
        ],
        cwd=str(root),
        input="\0".join((*candidates, "")).encode("utf-8", errors="surrogateescape"),
        capture_output=True,
    )
    if proc.returncode != 0:
        detail = proc.stderr.decode("utf-8", errors="replace").strip().splitlines()
        reason = detail[0] if detail else "git check-attr failed"
        return [f"git check-attr failed ({reason})"]

    tokens = proc.stdout.decode("utf-8", errors="surrogateescape").split("\0")
    attrs_by_path: dict[str, dict[str, str]] = {}
    for idx in range(0, len(tokens) - 2, 3):
        rel_path, attr_name, attr_value = tokens[idx], tokens[idx + 1], tokens[idx + 2]
        attrs_by_path.setdefault(rel_path, {})[attr_name] = attr_value

    unpinned: list[str] = []
    for candidate in candidates:
        attrs = attrs_by_path.get(candidate, {})
        if attrs.get("eol") != "lf" or attrs.get("text") == "unset":
            unpinned.append(probe_labels.get(candidate, candidate))
    return unpinned


def _check_hook_and_wrapper_wiring(
    manifest: dict[str, object],
    hook_dir: Path,
    texts: dict[str, str],
    failures: list[str],
) -> None:
    pre_commit = hook_dir / "pre-commit"
    pre_push = hook_dir / "pre-push"
    wrapper = ROOT / str(manifest["wrapper"])
    installer = ROOT / str(manifest["installer"]) if manifest.get("installer") else None

    if manifest["stamp_mode"] == "pre-commit":
        gate_needle = str(manifest["pre_commit_gate_needle"])
        if not _mentions(texts["pre_commit"], gate_needle):
            failures.append(f"{pre_commit.relative_to(ROOT)} must run the canonical merge-gate ({gate_needle})")
        if not _mentions(texts["pre_commit"], "verify_gate.py", "record"):
            failures.append(f"{pre_commit.relative_to(ROOT)} must stamp the staged tree after a green gate")

    if not _mentions(texts["pre_push"], "verify_gate.py", "check", "--remote-url", "$2"):
        failures.append(
            f"{pre_push.relative_to(ROOT)} must verify stamps through scripts/verify_gate.py check --remote-url \"$2\""
        )

    wrapper_needle = str(manifest["wrapper_gate_needle"])
    wrapper_text = texts["wrapper"]
    wrapper_ok = (
        (_mentions(wrapper_text, wrapper_needle) and _mentions(wrapper_text, "verify_gate.py", "record"))
        or (
            wrapper_needle == "verify_gate.py run"
            and _mentions(wrapper_text, "verify_gate.py", "run")
            and not _mentions(wrapper_text, "--no-record")
        )
    )
    if not wrapper_ok:
        failures.append(f"{wrapper.relative_to(ROOT)} must run the gate ({wrapper_needle}) and record a stamp")

    if installer is None:
        return
    rel_installer = installer.relative_to(ROOT)
    if not installer.exists():
        failures.append(f"missing required file: {rel_installer}")
        return
    try:
        installer_text = installer.read_text(encoding="utf-8")
    except OSError as exc:
        failures.append(f"unable to read {rel_installer}: {exc}")
        return
    if not (_mentions(installer_text, "core.hooksPath") and _mentions(installer_text, "pre-push")):
        failures.append(f"{rel_installer} must activate tracked hooks including pre-push")


def _check_ci_parity(
    ci_scripts: list[Path],
    ci_workflows: list[Path],
    failures: list[str],
) -> None:
    hygiene_script = ROOT / "scripts" / "check_ci_parity_hygiene.py"
    hygiene_exists = hygiene_script.exists()
    hygiene_ci_scripts: list[str] = []
    for script_path in ci_scripts:
        script_text = script_path.read_text(encoding="utf-8")
        if not _mentions(script_text, "verify_gate.py self-test"):
            failures.append(f"{script_path.relative_to(ROOT)} must run the gate wiring self-test")
        if hygiene_exists and _mentions(script_text, "check_ci_parity_hygiene.py --tracked"):
            hygiene_ci_scripts.append(script_path.relative_to(ROOT).as_posix())

    reusable_wf = ROOT / ".github" / "workflows" / "verify-githooks-kit.yml"
    reusable_text = reusable_wf.read_text(encoding="utf-8") if reusable_wf.exists() else ""
    pinned_reusable_re = re.compile(
        r"uses\s*:\s*GroepOnline/chefgroep-os/\.github/workflows/verify-githooks-kit\.yml@[0-9a-f]{40}\b"
    )
    reusable_delegates_pinned = any(
        pinned_reusable_re.search(_strip_shell_comment(ln)) for ln in reusable_text.splitlines()
    )
    for workflow_path in ci_workflows:
        workflow_text = workflow_path.read_text(encoding="utf-8")
        wf_calls_pinned_reusable = any(
            pinned_reusable_re.search(_strip_shell_comment(ln)) for ln in workflow_text.splitlines()
        )
        wf_has_self_test = (
            _mentions(workflow_text, "verify_gate.py self-test")
            or wf_calls_pinned_reusable
            or (
                _mentions(workflow_text, "verify-githooks-kit.yml")
                and (_mentions(reusable_text, "verify_gate.py self-test") or reusable_delegates_pinned)
            )
        )
        if not wf_has_self_test:
            failures.append(f"{workflow_path.relative_to(ROOT)} must run the same wiring self-test")
        if hygiene_exists:
            wf_has_hygiene = _mentions(
                workflow_text, "check_ci_parity_hygiene.py --tracked"
            ) or any(_mentions(workflow_text, rel_script) for rel_script in hygiene_ci_scripts)
            if not wf_has_hygiene:
                failures.append(
                    f"{workflow_path.relative_to(ROOT)} must run scripts/check_ci_parity_hygiene.py --tracked "
                    "(directly or via a declared ci_script)"
                )


def _workflow_invokes_cc_script(lines: list[str], title_expr: str) -> bool:
    pr_t = rf"['\"]?\$\{{\{{\s*{title_expr}\s*\}}\}}['\"]?"
    tvars = {
        m.group(1)
        for ln in lines
        if (m := re.match(rf"^([A-Za-z_]\w*)\s*:\s*{pr_t}$", ln))
    }
    return any(
        (
            m := re.match(
                r"^(?:-\s+)?(?:run:\s*)?(?:(?:ba)?sh\s+|\./)?scripts/check-conventional-commit\.sh\s+--subject\s+(.+)$",
                ln,
            )
        )
        and (
            re.fullmatch(pr_t, m.group(1))
            or ((vm := re.fullmatch(r'"?\$\{?([A-Za-z_]\w*)\}?"?', m.group(1))) and vm.group(1) in tvars)
        )
        for ln in lines
    )


def _check_conventional_commit_workflow(failures: list[str]) -> None:
    cc_wf = ROOT / ".github" / "workflows" / "conventional-commit.yml"
    cc_text = cc_wf.read_text(encoding="utf-8") if cc_wf.exists() else ""
    if not cc_wf.exists():
        failures.append("missing required workflow: .github/workflows/conventional-commit.yml")
    cc_lines = [_strip_shell_comment(ln).strip() for ln in cc_text.splitlines()]
    pr_t = r"['\"]?\$\{\{\s*github\.event\.pull_request\.title\s*\}\}['\"]?"
    base_sha_expr = r"['\"]?\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}['\"]?"
    cc_has_inputs = (
        any(re.fullmatch(rf"base_sha\s*:\s*{base_sha_expr}", ln) for ln in cc_lines)
        and any(re.fullmatch(rf"pr_title\s*:\s*{pr_t}", ln) for ln in cc_lines)
    )
    reusable_cc_wf = ROOT / ".github" / "workflows" / "reusable-conventional-commit.yml"
    reusable_cc_lines = (
        [_strip_shell_comment(ln).strip() for ln in reusable_cc_wf.read_text(encoding="utf-8").splitlines()]
        if reusable_cc_wf.exists()
        else []
    )
    cc_local_reusable = (
        any(
            re.fullmatch(r"uses\s*:\s*\./\.github/workflows/reusable-conventional-commit\.yml", ln)
            for ln in cc_lines
        )
        and cc_has_inputs
        and _workflow_invokes_cc_script(reusable_cc_lines, r"inputs\.pr_title")
    )
    cc_pinned_reusable = (
        any(
            re.fullmatch(
                r"uses\s*:\s*GroepOnline/chefgroep-os/\.github/workflows/reusable-conventional-commit\.yml@[0-9a-f]{40}",
                ln,
            )
            for ln in cc_lines
        )
        and cc_has_inputs
    )
    cc_ok = (
        _workflow_invokes_cc_script(cc_lines, r"github\.event\.pull_request\.title")
        or cc_local_reusable
        or cc_pinned_reusable
    )
    if not cc_ok:
        failures.append(
            ".github/workflows/conventional-commit.yml must invoke scripts/check-conventional-commit.sh --subject with github.event.pull_request.title (directly or via reusable-conventional-commit.yml)"
        )


def _load_kit_manifest(kit_manifest: Path, failures: list[str]) -> dict[str, object] | None:
    if not kit_manifest.exists():
        failures.append("missing required kit manifest: .githooks/kit.json")
        return None
    try:
        parsed_kit = json.loads(kit_manifest.read_text(encoding="utf-8"))
        return parsed_kit if isinstance(parsed_kit, dict) else {}
    except (OSError, ValueError) as exc:
        failures.append(f"invalid .githooks/kit.json: {exc}")
        return {}


def _resolve_staged_checks(
    manifest: dict[str, object],
    kit_data: dict[str, object] | None,
    failures: list[str],
) -> str:
    staged_checks = manifest.get("staged_checks")
    if isinstance(staged_checks, str):
        return staged_checks
    if not isinstance(kit_data, dict) or "staged_checks" not in kit_data:
        return "standard"
    kit_staged = kit_data.get("staged_checks")
    if kit_staged in VALID_STAGED_CHECKS:
        return str(kit_staged)
    failures.append(
        f".githooks/kit.json 'staged_checks' must be one of {VALID_STAGED_CHECKS}, got {kit_staged!r}"
    )
    return "standard"


_ENV_ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_VAR_REF_RE = re.compile(
    r"^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?-)([^}]+))?\})$"
)
_PYTHON_VALUE_FLAGS = frozenset({"-W", "-X", "-c", "-m", "--check-hash-based-pycs"})
_PYTHON_NON_SCRIPT_FLAGS = frozenset(
    {"-c", "-m", "-h", "--help", "--help-env", "--help-xoptions", "--help-all", "-V", "--version"}
)
_HYGIENE_HELP_FLAGS = frozenset({"-h", "--h", "--he", "--hel", "--help"})
_SHELL_DECL_BUILTINS = frozenset({"export", "local", "readonly", "declare", "typeset"})
_STAGED_GATES_BINS = frozenset({"chefgroep-staged-gates", "chefgroep-staged-gates.mjs"})
_BLOCK_OPENERS = frozenset({"if", "case", "for", "while", "until", "select", "{"})
_BLOCK_CLOSERS = frozenset({"fi", "esac", "done", "}"})
_BLOCK_PREFIX_KEYWORDS = frozenset({"if", "elif", "then", "else", "do", "{"})
_HEREDOC_RE = re.compile(r"(?<!<)<<(-?)\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\2")


def _split_shell_commands_with_ops(line: str) -> list[tuple[list[str], str | None, str | None]]:
    """Split an active shell line into (tokens, prev_op, next_op) tuples."""
    try:
        lexer = shlex.shlex(line, posix=True, punctuation_chars=";&|")
        lexer.whitespace_split = True
        raw_tokens = list(lexer)
    except ValueError:
        return []
    commands: list[list[str]] = []
    ops: list[str] = []
    current: list[str] = []
    for tok in raw_tokens:
        if tok not in (";", "&&", "||", "&", "|"):
            current.append(tok)
            continue
        if current:
            commands.append(current)
            ops.append(tok)
            current = []
    if current:
        commands.append(current)
    result: list[tuple[list[str], str | None, str | None]] = []
    for idx, cmd in enumerate(commands):
        prev_op = ops[idx - 1] if idx > 0 else None
        next_op = ops[idx] if idx < len(ops) else None
        result.append((cmd, prev_op, next_op))
    return result


def _strip_cmd_prefixes(tokens: list[str]) -> list[str]:
    """Strip leading shell keyword `if`, env assignments, and exec/command/env wrappers."""
    idx = 0
    if tokens and tokens[0] == "if":
        idx = 1
    while idx < len(tokens):
        tok = tokens[idx]
        if _ENV_ASSIGN_RE.match(tok) or tok in ("exec", "command", "env"):
            idx += 1
            continue
        break
    return tokens[idx:]


def _cmd_uses_exec(tokens: list[str]) -> bool:
    for tok in tokens:
        if _ENV_ASSIGN_RE.match(tok):
            continue
        return tok == "exec"
    return False


def _shebang_sets_errexit(first_line: str) -> bool:
    if not first_line.startswith("#!"):
        return False
    parts = first_line[2:].split()
    return any(p.startswith("-") and not p.startswith("--") and "e" in p[1:] for p in parts[1:])


def _update_errexit(cmd: list[str], errexit: bool) -> bool:
    if not cmd or cmd[0] != "set":
        return errexit
    idx = 1
    while idx < len(cmd):
        arg = cmd[idx]
        if arg == "--":
            break
        if arg in ("-o", "+o") and idx + 1 < len(cmd):
            if cmd[idx + 1] == "errexit":
                errexit = arg == "-o"
            idx += 2
            continue
        if arg.startswith("-") and not arg.startswith("--") and "e" in arg[1:]:
            errexit = True
        elif arg.startswith("+") and "e" in arg[1:]:
            errexit = False
        idx += 1
    return errexit


def _is_nonzero_exit_cmd(cmd: list[str]) -> bool:
    if len(cmd) != 2 or cmd[0] not in ("exit", "return"):
        return False
    code = cmd[1]
    if code in ("$?", "${?}"):
        return True
    return code.isdigit() and int(code) != 0


def _first_positional(
    args: list[str],
    value_flags: frozenset[str] = frozenset(),
) -> tuple[int, str] | None:
    idx = 0
    while idx < len(args):
        arg = args[idx]
        if arg == "--":
            return (idx + 1, args[idx + 1]) if idx + 1 < len(args) else None
        if arg == "-" or not arg.startswith("-"):
            return idx, arg
        if arg in value_flags:
            idx += 2
            continue
        idx += 1
    return None


def _short_flag_stops_script(flag: str) -> bool:
    for ch in flag[1:]:
        if ch in ("W", "X"):
            return False
        if ch in ("c", "m", "h", "V"):
            return True
    return False


def _has_python_non_script_flag(flags: list[str]) -> bool:
    idx = 0
    while idx < len(flags):
        flag = flags[idx]
        if flag == "--":
            return False
        if flag in _PYTHON_NON_SCRIPT_FLAGS:
            return True
        if flag in _PYTHON_VALUE_FLAGS:
            idx += 2
            continue
        if flag.startswith("-") and not flag.startswith("--") and _short_flag_stops_script(flag):
            return True
        idx += 1
    return False


def _is_literal_python_exe(token: str) -> bool:
    base = token.rsplit("/", 1)[-1]
    return base in ("python", "python3") or (base.startswith("python3.") and base[8:].isdigit())


def _is_python_exe(
    token: str,
    shell_vars: dict[str, str] | None = None,
    seen: frozenset[str] = frozenset(),
) -> bool:
    if _is_literal_python_exe(token):
        return True
    match = _VAR_REF_RE.match(token)
    if not match:
        return False
    var_name = match.group(1) or match.group(2)
    default_op = match.group(3)
    default_val = match.group(4)
    vars_map = shell_vars or {}
    if var_name in vars_map and var_name not in seen:
        val = vars_map[var_name]
        if val != "" or default_op != ":-":
            return _is_python_exe(val, vars_map, seen | {var_name})
    if default_val is not None:
        return _is_python_exe(default_val, vars_map, seen | {var_name})
    return False


def _update_shell_vars(
    cmd: list[str],
    shell_vars: dict[str, str],
    *,
    conditional: bool = False,
) -> None:
    if not cmd:
        return
    if cmd[0] == "unset":
        for name in cmd[1:]:
            if not name.startswith("-"):
                shell_vars.pop(name, None)
        return
    if cmd[0] in _SHELL_DECL_BUILTINS:
        tokens = [tok for tok in cmd[1:] if not tok.startswith("-")]
    elif all(_ENV_ASSIGN_RE.match(tok) for tok in cmd):
        tokens = cmd
    else:
        return
    for tok in tokens:
        if _ENV_ASSIGN_RE.match(tok):
            name, value = tok.split("=", 1)
            if conditional:
                if name in shell_vars and not _is_python_exe(value, shell_vars):
                    shell_vars[name] = value
            else:
                shell_vars[name] = value


def _has_staged_hygiene_args(script_args: list[str]) -> bool:
    return "--staged" in script_args and not any(arg in _HYGIENE_HELP_FLAGS for arg in script_args)


def _cmd_invokes_staged_gates(
    tokens: list[str],
    _shell_vars: dict[str, str] | None = None,
) -> bool:
    """Return True iff a tokenized simple command invokes chefgroep-staged-gates staged."""
    cmd_tokens = _strip_cmd_prefixes(tokens)
    if len(cmd_tokens) < 2:
        return False
    exe = cmd_tokens[0].rsplit("/", 1)[-1]
    args = cmd_tokens[1:]
    if exe in _STAGED_GATES_BINS:
        return "staged" in args
    if exe == "node":
        pos = _first_positional(args)
        if pos is None or any(flag in ("-e", "--eval", "-p", "--print") for flag in args[: pos[0]]):
            return False
        idx, script = pos
        return script.rsplit("/", 1)[-1] in _STAGED_GATES_BINS and "staged" in args[idx + 1 :]
    if exe == "npx":
        pos = _first_positional(args)
        if pos is None:
            return False
        idx, pkg = pos
        return pkg in ("chefgroep-staged-gates", "@groeponline/staged-gates") and "staged" in args[idx + 1 :]
    if exe == "pnpm":
        pos = _first_positional(args)
        if pos is None:
            return False
        idx, sub = pos
        rest = args[idx + 1 :]
        if sub == "exec":
            return _cmd_invokes_staged_gates(rest)
        return sub in ("chefgroep-staged-gates", "@groeponline/staged-gates") and "staged" in rest
    return False


def _cmd_invokes_staged_hygiene(
    tokens: list[str],
    shell_vars: dict[str, str] | None = None,
) -> bool:
    """Return True iff a tokenized simple command executes check_ci_parity_hygiene.py --staged."""
    cmd_tokens = _strip_cmd_prefixes(tokens)
    if len(cmd_tokens) < 2:
        return False
    exe_token = cmd_tokens[0]
    exe = exe_token.rsplit("/", 1)[-1]
    args = cmd_tokens[1:]
    if exe == "check_ci_parity_hygiene.py":
        return _has_staged_hygiene_args(args)
    if _is_python_exe(exe_token, shell_vars):
        pos = _first_positional(args, value_flags=_PYTHON_VALUE_FLAGS)
        if pos is None or _has_python_non_script_flag(args[: pos[0]]):
            return False
        idx, script = pos
        return (
            script.rsplit("/", 1)[-1] == "check_ci_parity_hygiene.py"
            and _has_staged_hygiene_args(args[idx + 1 :])
        )
    return False


def _cmd_enforced(
    items: list[tuple[list[str], str | None, str | None]],
    idx: int,
    errexit: bool,
    matcher: Callable[[list[str], dict[str, str]], bool],
    shell_vars: dict[str, str],
) -> bool:
    cmd, prev_op, next_op = items[idx]
    if (cmd and cmd[0] == "if") or not matcher(cmd, shell_vars):
        return False
    if prev_op in ("||", "&&"):
        return False
    if next_op in ("&", "|", "&&"):
        return False
    if next_op == "||":
        next_cmd = items[idx + 1][0] if idx + 1 < len(items) else []
        return _is_nonzero_exit_cmd(next_cmd)
    if _cmd_uses_exec(cmd):
        return True
    return errexit


def _strip_block_keywords(cmd: list[str]) -> list[str]:
    idx = 0
    while idx < len(cmd) and cmd[idx] in _BLOCK_PREFIX_KEYWORDS:
        idx += 1
    return cmd[idx:]


def _update_block_depth(cmd: list[str], depth: int) -> int:
    if not cmd:
        return depth
    opened = False
    for tok in cmd:
        if tok in _BLOCK_OPENERS:
            depth += 1
            opened = True
        elif tok not in _BLOCK_PREFIX_KEYWORDS:
            break
    if not opened and (
        (cmd[0] == "function" and "{" in cmd)
        or (len(cmd) >= 2 and (cmd[-1] == "{" or (cmd[0].endswith("()") and cmd[1] == "{")))
    ):
        depth += 1
    if cmd[0] in _BLOCK_CLOSERS or (cmd[-1] == "esac" and ";;" in cmd):
        depth = max(0, depth - 1)
    return depth


def _invokes_enforced_cmd(
    text: str,
    matcher: Callable[[list[str], dict[str, str]], bool],
) -> bool:
    lines = text.splitlines()
    errexit = _shebang_sets_errexit(lines[0]) if lines else False
    shell_vars: dict[str, str] = {}
    block_depth = 0
    heredoc_end: str | None = None
    heredoc_strip_tabs = False
    for line in lines:
        if heredoc_end is not None:
            candidate = line.lstrip("\t") if heredoc_strip_tabs else line
            if candidate == heredoc_end:
                heredoc_end = None
            continue
        active = _strip_shell_comment(line).strip()
        if not active:
            continue
        heredoc_match = _HEREDOC_RE.search(active)
        if heredoc_match:
            heredoc_strip_tabs = bool(heredoc_match.group(1))
            heredoc_end = heredoc_match.group(3)
        items = _split_shell_commands_with_ops(active)
        for idx, (cmd, prev_op, next_op) in enumerate(items):
            block_depth = _update_block_depth(cmd, block_depth)
            in_conditional = block_depth > 0 or prev_op in ("&&", "||")
            inner_cmd = _strip_block_keywords(cmd)
            new_errexit = _update_errexit(inner_cmd, errexit)
            if not in_conditional or not new_errexit:
                errexit = new_errexit
            if prev_op != "|" and next_op not in ("|", "&"):
                _update_shell_vars(inner_cmd, shell_vars, conditional=in_conditional)
            if block_depth == 0 and _cmd_enforced(items, idx, errexit, matcher, shell_vars):
                return True
    return False


def _invokes_staged_gates(text: str) -> bool:
    """Return True iff the hook script unconditionally runs `chefgroep-staged-gates staged` and propagates failure."""
    return _invokes_enforced_cmd(text, _cmd_invokes_staged_gates)


def _invokes_staged_hygiene(text: str) -> bool:
    """Return True iff the hook script unconditionally runs `check_ci_parity_hygiene.py --staged` and propagates failure."""
    return _invokes_enforced_cmd(text, _cmd_invokes_staged_hygiene)


def _check_staged_hook_wiring(staged_checks: str, commit_text: str, failures: list[str]) -> None:
    if staged_checks == "chefgroep-staged-gates":
        if not _invokes_staged_gates(commit_text):
            failures.append("pre-commit must invoke chefgroep-staged-gates staged")
        return
    for needle, label in (
        ("scan-staged-secrets.sh", "scripts/scan-staged-secrets.sh"),
        ("git diff --cached --check", "git diff --cached --check"),
        ("check_staged_token_limits.py", "scripts/check_staged_token_limits.py"),
    ):
        if not _mentions(commit_text, needle):
            failures.append(f"pre-commit must run {label}")
    if not _invokes_staged_hygiene(commit_text):
        failures.append("pre-commit must run scripts/check_ci_parity_hygiene.py --staged")


def _check_repo_gate_command(
    repo_config: Path,
    manifest: dict[str, object],
    failures: list[str],
) -> None:
    if not repo_config.exists():
        return
    repo_cfg = load_repo_config()
    repo_gate = repo_cfg.get("gate_command")
    if not isinstance(repo_gate, str) or not repo_gate.strip():
        return
    if repo_gate.strip() != manifest["canonical_gate"]:
        failures.append(
            f".githooks/repo.json gate_command ({repo_gate.strip()!r}) must match "
            f".verify-gate.json canonical_gate ({manifest['canonical_gate']!r})"
        )


def _verify_managed_files(
    kit_data: dict[str, object] | None,
    staged_checks: str,
    failures: list[str],
) -> str | None:
    if kit_data is None:
        return None
    managed = kit_data.get("managed_files")
    raw_ver = kit_data.get("version")
    kit_version = raw_ver if isinstance(raw_ver, str) and raw_ver else None
    if kit_version is None:
        failures.append(".githooks/kit.json must declare a pinned version")
    min_managed = 9 if staged_checks == "standard" else 5
    if not isinstance(managed, dict):
        failures.append(".githooks/kit.json must list managed_files checksums")
        return kit_version
    if len(managed) < min_managed:
        failures.append(".githooks/kit.json must list managed_files checksums")
    for rel_path, expected_sha in sorted(managed.items()):
        target = ROOT / rel_path
        if not target.exists():
            failures.append(f"kit drift: missing managed file {rel_path}")
            continue
        actual_file_sha = _sha256_lf(target)
        if actual_file_sha != expected_sha:
            failures.append(
                f"kit drift: {rel_path} checksum mismatch "
                f"(expected {str(expected_sha)[:12]}, got {actual_file_sha[:12]})"
            )
    return kit_version


def _verify_canonical_manifest(
    canonical_manifest_path: Path,
    kit_data: dict[str, object] | None,
    failures: list[str],
) -> None:
    if not canonical_manifest_path.exists():
        failures.append(f"canonical manifest not found: {canonical_manifest_path}")
        return
    try:
        canonical = json.loads(canonical_manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        failures.append(f"invalid canonical manifest {canonical_manifest_path}: {exc}")
        return
    if not isinstance(canonical, dict):
        failures.append(f"canonical manifest {canonical_manifest_path} must be a JSON object")
        return
    canonical_ver = canonical.get("version")
    canonical_managed = canonical.get("managed_files")
    if not isinstance(canonical_ver, str) or not canonical_ver:
        failures.append(f"canonical manifest {canonical_manifest_path} missing version")
        return
    if not isinstance(canonical_managed, dict) or not canonical_managed:
        failures.append(f"canonical manifest {canonical_manifest_path} missing managed_files")
        return

    local_ver = kit_data.get("version") if isinstance(kit_data, dict) else None
    if local_ver != canonical_ver:
        failures.append(
            f"canonical drift: .githooks/kit.json version={local_ver!r} "
            f"does not match canonical manifest version={canonical_ver!r}"
        )
    local_managed = kit_data.get("managed_files") if isinstance(kit_data, dict) else None
    if not isinstance(local_managed, dict):
        failures.append("canonical drift: .githooks/kit.json missing managed_files map")
        local_managed = {}

    extra_local = sorted(set(local_managed) - set(canonical_managed))
    for rel_path in extra_local:
        failures.append(f"canonical drift: unexpected extra entry in .githooks/kit.json: {rel_path}")

    for rel_path, expected_sha in sorted(canonical_managed.items()):
        exp_str = str(expected_sha)
        local_sha = local_managed.get(rel_path)
        if local_sha != exp_str:
            failures.append(
                f"canonical drift: .githooks/kit.json {rel_path} "
                f"(canonical {exp_str}, local {local_sha!r})"
            )
        target = ROOT / rel_path
        if not target.exists():
            failures.append(f"canonical drift: missing managed file {rel_path} (canonical {exp_str})")
            continue
        actual_sha = _sha256_lf(target)
        if actual_sha != exp_str:
            failures.append(
                f"canonical drift: {rel_path} SHA-256 mismatch "
                f"(canonical {exp_str}, got {actual_sha})"
            )


def _check_githooks_kit(
    manifest: dict[str, object],
    commit_text: str,
    executable_paths: list[Path],
    failures: list[str],
    canonical_manifest_path: Path | None = None,
) -> str | None:
    kit_data = _load_kit_manifest(ROOT / ".githooks" / "kit.json", failures)
    staged_checks = _resolve_staged_checks(manifest, kit_data, failures)

    commit_msg = ROOT / ".githooks" / "commit-msg"
    repo_config = ROOT / ".githooks" / "repo.json"
    commit_checker = ROOT / "scripts" / "check-conventional-commit.sh"
    secret_scanner = ROOT / "scripts" / "scan-staged-secrets.sh"
    token_checker = ROOT / "scripts" / "check_staged_token_limits.py"
    tracked_secret_scanner = ROOT / "scripts" / "scan_secrets.py"
    hygiene_checker = ROOT / "scripts" / "check_ci_parity_hygiene.py"
    if staged_checks == "chefgroep-staged-gates":
        kit_required: tuple[Path, ...] = (commit_msg, repo_config, commit_checker)
    else:
        kit_required = (
            commit_msg,
            repo_config,
            secret_scanner,
            commit_checker,
            token_checker,
            tracked_secret_scanner,
            hygiene_checker,
        )
    for path in kit_required:
        if not path.exists():
            failures.append(f"missing required kit file: {path.relative_to(ROOT)}")
    if commit_msg.exists() and not _mentions(
        commit_msg.read_text(encoding="utf-8"),
        "check-conventional-commit.sh",
    ):
        failures.append(
            "commit-msg must validate conventional commits via scripts/check-conventional-commit.sh"
        )
    _check_staged_hook_wiring(staged_checks, commit_text, failures)
    if not _mentions(commit_text, CI_LOCAL_SKIP_PREFIX):
        failures.append(
            "pre-commit must reject active CI_LOCAL_SKIP_* preflight skip variables before running checks"
        )
    _check_repo_gate_command(repo_config, manifest, failures)

    husky_tracked = git_optional("ls-files", "--", ".husky")
    if husky_tracked:
        failures.append(f"legacy .husky/ files must be removed: {husky_tracked}")
    executable_paths.extend(
        path for path in (commit_msg, secret_scanner, commit_checker) if path.exists()
    )
    kit_version = _verify_managed_files(kit_data, staged_checks, failures)
    if canonical_manifest_path is not None:
        _verify_canonical_manifest(canonical_manifest_path, kit_data, failures)
    return kit_version


def _check_ci_local_skip_enforcement(failures: list[str]) -> None:
    """Verify in-process that CI_LOCAL_SKIP_* detection and fail-closed guards work."""
    falsy_env = {
        "CI_LOCAL_SKIP_EMPTY": "",
        "CI_LOCAL_SKIP_ZERO": "0",
        "CI_LOCAL_SKIP_FALSE": "false",
        "CI_LOCAL_SKIP_FALSE_UPPER": "FALSE",
        "CI_LOCAL_SKIP_NO": "no",
        "CI_LOCAL_SKIP_NO_UPPER": "NO",
        "UNRELATED_VAR": "1",
    }
    falsy_found = active_ci_local_skip_vars(falsy_env)
    if falsy_found:
        failures.append(f"CI_LOCAL_SKIP_* self-check treated falsy values as active: {falsy_found}")
    truthy_env = {
        "CI_LOCAL_SKIP_NPM": "1",
        "CI_LOCAL_SKIP_AUDIT": "true",
        "CI_LOCAL_SKIP_ZERO": "0",
    }
    truthy_found = active_ci_local_skip_vars(truthy_env)
    if truthy_found != ["CI_LOCAL_SKIP_AUDIT", "CI_LOCAL_SKIP_NPM"]:
        failures.append(f"CI_LOCAL_SKIP_* self-check unexpected active vars: {truthy_found}")
    try:
        require_no_ci_local_skip_vars("run canonical gate", env=truthy_env)
    except GateError as exc:
        msg = str(exc)
        if "CI_LOCAL_SKIP_NPM" not in msg or "CI_LOCAL_SKIP_AUDIT" not in msg or "unset" not in msg:
            failures.append(f"CI_LOCAL_SKIP_* self-check error missing guidance: {msg}")
    else:
        failures.append("CI_LOCAL_SKIP_* self-check did not raise GateError for active skip vars")


def cmd_self_test(args: argparse.Namespace) -> int:
    """Wiring and integrity invariants. Runs inside CI workflows and local gates.

    Only static facts about the checkout are asserted: manifest schema, pinned
    verifier version and SHA-256 integrity, hook wiring, tracked executable
    modes, and CI parity. Local git config (core.hooksPath) is reported by
    `status`, not required here, so a fresh CI clone satisfies the same
    invariants.
    """
    failures: list[str] = []

    def expect(condition: bool, message: str) -> None:
        if not condition:
            failures.append(message)

    manifest_arg = getattr(args, "manifest", None)
    manifest_path = Path(manifest_arg) if manifest_arg else (ROOT / MANIFEST_NAME)
    manifest = load_manifest(manifest_path, require_file=True)

    expect(
        manifest["verifier_version"] == VERIFY_GATE_VERSION,
        f"manifest verifier_version={manifest['verifier_version']!r} does not match verifier v{VERIFY_GATE_VERSION}",
    )
    pinned_sha = manifest.get("verifier_sha256")
    actual_sha = verifier_sha256()
    expect(
        bool(pinned_sha) and pinned_sha == actual_sha,
        f"manifest verifier_sha256={pinned_sha!r} does not match scripts/verify_gate.py ({actual_sha})",
    )

    hook_dir = ROOT / manifest["hook_dir"]
    pre_commit = hook_dir / "pre-commit"
    pre_push = hook_dir / "pre-push"
    wrapper = ROOT / manifest["wrapper"]
    installer = ROOT / manifest["installer"] if manifest.get("installer") else None
    ci_scripts = [ROOT / p for p in manifest["ci_scripts"]]
    ci_workflows = [ROOT / p for p in manifest["ci_workflows"]]
    resolved_self = Path(__file__).resolve()
    verifier_script = resolved_self if resolved_self.is_relative_to(ROOT) else (ROOT / "scripts" / "verify_gate.py")

    required_files = [pre_commit, pre_push, wrapper, *ci_scripts, *ci_workflows]
    if installer is not None:
        required_files.append(installer)

    for path in required_files:
        expect(path.exists(), f"missing required file: {path.relative_to(ROOT)}")
    if failures:
        for failure in failures:
            print(f"verify-gate: {failure}", file=sys.stderr)
        return 1

    commit_text = pre_commit.read_text(encoding="utf-8")
    push_text = pre_push.read_text(encoding="utf-8")
    wrapper_text = wrapper.read_text(encoding="utf-8")

    _check_hook_and_wrapper_wiring(
        manifest,
        hook_dir,
        {"pre_commit": commit_text, "pre_push": push_text, "wrapper": wrapper_text},
        failures,
    )
    _check_ci_parity(ci_scripts, ci_workflows, failures)

    executable_paths = [verifier_script, pre_push, wrapper]
    if installer is not None:
        executable_paths.append(installer)
    if manifest["hook_dir"] == ".githooks" or manifest["stamp_mode"] == "pre-commit":
        executable_paths.append(pre_commit)

    commit_checker = ROOT / "scripts" / "check-conventional-commit.sh"
    is_githooks = manifest["hook_dir"] == ".githooks"
    if commit_checker.exists() or is_githooks:
        _check_conventional_commit_workflow(failures)

    canonical_manifest_arg = getattr(args, "canonical_manifest", None)
    canonical_manifest_path = Path(canonical_manifest_arg) if canonical_manifest_arg else None
    kit_version = (
        _check_githooks_kit(
            manifest,
            commit_text,
            executable_paths,
            failures,
            canonical_manifest_path=canonical_manifest_path,
        )
        if is_githooks
        else None
    )

    for path in executable_paths:
        rel = str(path.relative_to(ROOT))
        tracked = git_optional("ls-files", "-s", "--", rel)
        expect(bool(tracked), f"{rel} is untracked; git add it with mode 100755")
        expect(_mode_is_executable(path), f"{rel} must be tracked executable")

    missing_lf = _gitattributes_missing_lf_rules(ROOT, hook_dir=manifest["hook_dir"])
    if missing_lf is None:
        expect(
            False,
            f"missing .gitattributes with LF line-ending rules for {manifest['hook_dir']}/* and *.sh",
        )
    elif missing_lf:
        preview = ", ".join(missing_lf[:5])
        extra = f" (+{len(missing_lf) - 5} more)" if len(missing_lf) > 5 else ""
        expect(
            False,
            f".gitattributes must pin eol=lf for: {preview}{extra}",
        )

    for text, label in (
        (commit_text, str(pre_commit.relative_to(ROOT))),
        (push_text, str(pre_push.relative_to(ROOT))),
        (wrapper_text, str(wrapper.relative_to(ROOT))),
    ):
        expect(
            LEDGER_NAME not in text,
            f"{label} must not hardcode the ledger name; scripts/verify_gate.py owns it",
        )

    _check_ci_local_skip_enforcement(failures)

    if failures:
        for failure in failures:
            print(f"verify-gate: {failure}", file=sys.stderr)
        print("verify-gate: gate wiring is inconsistent", file=sys.stderr)
        return 1
    if kit_version:
        print(f"verify-gate: hooks, gate wiring, kit v{kit_version} checksums and CI parity consistent")
    else:
        print("verify-gate: hooks, gate wiring and CI parity consistent")
    return 0


# --- main


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="verify_gate.py",
        description="Record and verify green merge-gate evidence per tree.",
    )
    parser.add_argument("--manifest", help="optional path to .verify-gate.json manifest")
    sub = parser.add_subparsers(dest="command")

    run_cmd = sub.add_parser("run", help="run the canonical local merge-gate and stamp the staged tree on success")
    run_cmd.add_argument("--manifest", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    run_cmd.add_argument(
        "--no-record",
        action="store_true",
        help="run the canonical merge-gate without recording a tree stamp",
    )
    run_cmd.set_defaults(func=cmd_run)

    record = sub.add_parser("record", help="stamp the currently staged tree after a green gate run")
    record.add_argument("--manifest", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    record.add_argument("--gate", default=None, help="gate command that produced the stamp (defaults to manifest canonical_gate)")
    record.set_defaults(func=cmd_record)

    check = sub.add_parser("check", help="verify stamps for the commits a push would transfer")
    check.add_argument("--remote-url", help="actual push destination URL passed as $2 by Git pre-push")
    check.add_argument("--refs", nargs="*", help="pre-push ref lines; read from stdin when omitted")
    check.set_defaults(func=cmd_check)

    status = sub.add_parser("status", help="show hook activation and stamp state")
    status.set_defaults(func=cmd_status)

    gate_cmd = sub.add_parser("gate-command", help="print canonical local merge-gate command")
    gate_cmd.set_defaults(func=cmd_gate_command)

    self_test = sub.add_parser("self-test", help="assert manifest, integrity, hook, wrapper and CI wiring")
    self_test.add_argument(
        "--canonical-manifest",
        default=None,
        help="optional path to canonical githooks-kit manifest.json to verify kit.json and managed files against",
    )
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
