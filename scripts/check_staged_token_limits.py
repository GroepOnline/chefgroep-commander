#!/usr/bin/env python3
"""Bound the size of hand-maintained, agent-editable files in Git's index.

Shared .githooks kit v1.2.0: inspects Git index blobs (never worktree copies)
and excludes lockfiles, generated directories, binary assets, and optional
repository-specific paths declared in `.githooks/repo.json`
(`token_limit_exclude`), while ratcheting existing oversized files via
`legacy_size_caps` (or `token_limit_legacy_caps`).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
WARN_BYTES = 5_000 * 4
BLOCK_BYTES = 7_500 * 4
REPO_CONFIG_PATH = ".githooks/repo.json"

LOCK_NAMES = frozenset({
    "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml",
    "yarn.lock", "bun.lock", "bun.lockb", "uv.lock", "poetry.lock",
    "pipfile.lock", "cargo.lock", "gemfile.lock", "composer.lock", "flake.lock",
})
GENERATED_DIRS = frozenset({
    "node_modules", "vendor", "dist", "build", "coverage", ".next",
    ".nuxt", ".output", ".venv", "venv", "__pycache__", "generated",
    "__generated__", "gen", "codegen", ".turbo", ".cache",
})
BINARY_SUFFIXES = frozenset({
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg",
    ".pdf", ".zip", ".gz", ".tgz", ".tar", ".7z", ".wasm",
    ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4",
    ".webm", ".mov", ".class", ".pyc", ".so", ".dll", ".exe",
    ".snap", ".map", ".ipynb",
})
AUTHORED_SUFFIXES = frozenset({
    ".py", ".pyi", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx",
    ".mts", ".cts", ".go", ".rs", ".java", ".kt", ".rb", ".php",
    ".c", ".h", ".cpp", ".hpp", ".cs", ".sh", ".bash", ".zsh",
    ".ps1", ".sql", ".graphql", ".proto", ".html", ".css",
    ".scss", ".vue", ".svelte", ".json", ".jsonc", ".yaml",
    ".yml", ".toml", ".ini", ".cfg", ".xml", ".md", ".mdx",
    ".rst", ".txt", ".adoc", ".tf", ".tfvars", ".dockerfile",
})
AUTHORED_NAMES = frozenset({
    "dockerfile", "makefile", "justfile", "procfile", "readme", "license",
    "agents.md", ".gitignore", ".gitattributes", ".editorconfig",
})

_MISSING_OBJECT_MARKERS = (
    "does not exist in",
    "exists on disk, but not in",
    "invalid object name",
    "not a valid object name",
    "needed a single revision",
    "does not exist",
    "unknown revision",
    "path not in the working tree",
)


def _normalize_path(path: str) -> str:
    return path.replace("\\", "/").removeprefix("./").rstrip("/")


def git(*args: str, literal_paths: bool = False, stdin: bytes | None = None) -> bytes:
    command = ["git"]
    if literal_paths:
        command.append("--literal-pathspecs")
    command.extend(args)
    return subprocess.check_output(command, input=stdin, stderr=subprocess.PIPE)


def _read_git_blob_optional(spec: str) -> bytes | None:
    try:
        return git("show", spec)
    except subprocess.CalledProcessError as exc:
        stderr_text = (exc.stderr or b"").decode("utf-8", errors="replace").lower()
        if any(marker in stderr_text for marker in _MISSING_OBJECT_MARKERS):
            return None
        raise


def _parse_legacy_caps_map(raw_caps: object, field_name: str, source: str) -> dict[str, int]:
    if not isinstance(raw_caps, dict):
        raise ValueError(f"{field_name} in {source} must be an object")
    parsed: dict[str, int] = {}
    for key, value in raw_caps.items():
        if not isinstance(key, str) or not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise ValueError(f"invalid {field_name} entry in {source} for {key!r}: {value!r}")
        normalized = _normalize_path(key)
        if normalized:
            parsed[normalized] = value
    return parsed


def _parse_repo_config(raw_bytes: bytes, source: str) -> tuple[frozenset[str], dict[str, int], bool]:
    try:
        data = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ValueError(f"malformed JSON in {source}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"{source} must contain a JSON object")

    raw_excludes = data.get("token_limit_exclude")
    excludes: frozenset[str] = frozenset()
    if raw_excludes is not None:
        if not isinstance(raw_excludes, list) or any(not isinstance(item, str) for item in raw_excludes):
            raise ValueError(f"token_limit_exclude in {source} must be an array of strings")
        excludes = frozenset(
            normalized
            for item in raw_excludes
            for normalized in (_normalize_path(item),)
            if normalized
        )

    has_legacy_caps = False
    legacy_caps: dict[str, int] = {}
    for field_name in ("token_limit_legacy_caps", "legacy_size_caps"):
        if field_name in data:
            has_legacy_caps = True
            raw_caps = data[field_name]
            if raw_caps is not None:
                parsed = _parse_legacy_caps_map(raw_caps, field_name, source)
                legacy_caps.update(parsed)

    return excludes, legacy_caps, has_legacy_caps


def _load_repo_config_with_presence(
    ref: str = "HEAD",
    *,
    prefer_index: bool = False,
) -> tuple[frozenset[str], dict[str, int], bool]:
    specs: list[str]
    if prefer_index:
        specs = [f":{REPO_CONFIG_PATH}", f"{ref}:{REPO_CONFIG_PATH}"]
    elif ref == "HEAD":
        specs = [f"HEAD:{REPO_CONFIG_PATH}", f":{REPO_CONFIG_PATH}"]
    else:
        specs = [f"{ref}:{REPO_CONFIG_PATH}"]

    for spec in specs:
        raw_bytes = _read_git_blob_optional(spec)
        if raw_bytes is not None:
            return _parse_repo_config(raw_bytes, spec)
    return frozenset(), {}, False


def load_repo_config(ref: str = "HEAD", *, prefer_index: bool = False) -> tuple[frozenset[str], dict[str, int]]:
    excludes, legacy_caps, _ = _load_repo_config_with_presence(ref, prefer_index=prefer_index)
    return excludes, legacy_caps


def load_repo_exclusions(*, prefer_index: bool = True) -> frozenset[str]:
    excludes, _ = load_repo_config("HEAD", prefer_index=prefer_index)
    return excludes


def is_authored_candidate(path: str, extra_excludes: frozenset[str]) -> bool:
    normalized = path.replace("\\", "/").removeprefix("./")
    if any(normalized == item or normalized.startswith(f"{item}/") for item in extra_excludes):
        return False
    parts = PurePosixPath(normalized).parts
    if not parts:
        return False
    name = parts[-1].lower()
    if any(part.lower() in GENERATED_DIRS or part.lower().endswith(".egg-info") for part in parts[:-1]):
        return False
    if name in LOCK_NAMES or name.endswith((".lock", ".lockb", "-lock.json", ".lock.json")):
        return False
    if name.endswith((".generated.ts", ".generated.tsx", ".generated.js", ".generated.py", ".g.dart",
                      ".pb.go", "_pb2.py", "_pb2_grpc.py", ".min.js", ".min.css")):
        return False
    suffix = PurePosixPath(name).suffix
    return suffix not in BINARY_SUFFIXES and (suffix in AUTHORED_SUFFIXES or name in AUTHORED_NAMES)


MAX_PATHSPEC_BATCH_BYTES = 8_192


def _iter_path_batches(paths: list[str], max_bytes: int = MAX_PATHSPEC_BATCH_BYTES) -> list[list[str]]:
    batches: list[list[str]] = []
    current: list[str] = []
    current_bytes = 0
    for path in paths:
        # Reserve room for quoting/separators so argv stays well under Windows' 32K CreateProcessW limit.
        entry_bytes = len(os.fsencode(path)) + 4
        if current and current_bytes + entry_bytes > max_bytes:
            batches.append(current)
            current = []
            current_bytes = 0
        current.append(path)
        current_bytes += entry_bytes
    if current:
        batches.append(current)
    return batches


def _parse_ls_files_stage(entries: bytes, wanted: set[str] | None = None) -> dict[str, str]:
    result: dict[str, str] = {}
    for entry in entries.split(b"\0"):
        if not entry:
            continue
        metadata, separator, recorded_path = entry.partition(b"\t")
        if not separator:
            continue
        decoded = os.fsdecode(recorded_path)
        if wanted is not None and decoded not in wanted:
            continue
        mode, object_id, stage = metadata.decode("ascii").split()
        if stage == "0" and mode in ("100644", "100755"):
            result[decoded] = object_id
    return result


def staged_blob_ids(paths: list[str]) -> dict[str, str]:
    if not paths:
        return {}
    wanted = set(paths)
    result: dict[str, str] = {}
    for chunk in _iter_path_batches(paths):
        entries = git("ls-files", "--stage", "-z", "--", *chunk, literal_paths=True)
        result.update(_parse_ls_files_stage(entries, wanted=wanted))
    return result


def _repo_root() -> str:
    raw_root = git("rev-parse", "--show-toplevel")
    if os.name == "nt" and raw_root.endswith(b"\r\n"):
        raw_root = raw_root.removesuffix(b"\r\n")
    else:
        raw_root = raw_root.removesuffix(b"\n")
    return os.fsdecode(raw_root)


def tracked_blob_ids() -> dict[str, str]:
    repo_root = _repo_root()
    entries = git("-C", repo_root, "ls-files", "--full-name", "--stage", "-z")
    return _parse_ls_files_stage(entries)


def _parse_ls_tree(entries: bytes) -> dict[str, str]:
    result: dict[str, str] = {}
    for entry in entries.split(b"\0"):
        if not entry:
            continue
        metadata, separator, recorded_path = entry.partition(b"\t")
        if not separator:
            continue
        parts = metadata.decode("ascii").split()
        if len(parts) != 3:
            continue
        mode, obj_type, object_id = parts
        if obj_type == "blob" and mode in ("100644", "100755"):
            result[_normalize_path(os.fsdecode(recorded_path))] = object_id
    return result


def tree_blob_ids(ref: str, paths: list[str]) -> dict[str, str]:
    if not paths:
        return {}
    result: dict[str, str] = {}
    for chunk in _iter_path_batches(paths):
        entries = git("ls-tree", "-z", ref, "--", *chunk, literal_paths=True)
        result.update(_parse_ls_tree(entries))
    return result


def staged_blob_id(path: str) -> str | None:
    return staged_blob_ids([path]).get(path)


def staged_blob_sizes(oids: list[str]) -> dict[str, int]:
    unique_oids = list(dict.fromkeys(oids))
    if not unique_oids:
        return {}
    joined = "\n".join(unique_oids)
    payload = f"{joined}\n".encode("ascii")
    out = git("cat-file", "--batch-check=%(objectsize)", stdin=payload)
    lines = out.decode("ascii").splitlines()
    if len(lines) != len(unique_oids):
        raise ValueError(f"unexpected cat-file --batch-check output count: {len(lines)} != {len(unique_oids)}")
    return {oid: int(line) for oid, line in zip(unique_oids, lines)}


def effective_block_bytes(path: str, legacy_caps: dict[str, int]) -> tuple[int, bool]:
    normalized = _normalize_path(path)
    cap = legacy_caps.get(normalized)
    if cap is not None and cap > BLOCK_BYTES:
        return cap, True
    return BLOCK_BYTES, False


def _is_zero_sha(ref: str) -> bool:
    return len(ref) >= 40 and all(ch == "0" for ch in ref)


def _is_truthy_env(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in ("1", "true", "yes")


def _verify_commit(ref: str) -> str:
    try:
        out = git("rev-parse", "--verify", f"{ref}^{{commit}}")
    except subprocess.CalledProcessError as exc:
        raise ValueError(f"invalid baseline commit ref: {ref!r}") from exc
    return out.decode("ascii").strip()


def _resolve_base_ref(explicit_base: str | None) -> str | None:
    if explicit_base is not None:
        cleaned = explicit_base.strip()
        if not cleaned or _is_zero_sha(cleaned):
            raise ValueError(f"invalid --base ref: {explicit_base!r}")
        return _verify_commit(cleaned)
    env_base = os.environ.get("BASE_SHA", "").strip()
    if env_base and not _is_zero_sha(env_base):
        return _verify_commit(env_base)
    try:
        out = git("merge-base", "HEAD", "origin/main")
    except subprocess.CalledProcessError:
        return None
    resolved = out.decode("ascii").strip()
    return resolved or None


def enforce_legacy_caps_ratchet(
    head_caps: dict[str, int],
    base_ref: str,
) -> tuple[dict[str, int], bool]:
    _, base_caps, base_has_caps = _load_repo_config_with_presence(base_ref, prefer_index=False)
    short_base = base_ref[:12]
    blocked = False
    enforced: dict[str, int] = {}

    if base_has_caps:
        for path, head_cap in sorted(head_caps.items()):
            base_cap = base_caps.get(path)
            if base_cap is None:
                if head_cap > BLOCK_BYTES:
                    print(
                        f"token-limit: BLOCK: {path!r}: legacy cap {head_cap} bytes added "
                        f"in .githooks/repo.json (absent in base {short_base}; new legacy caps are forbidden)",
                        file=sys.stderr,
                    )
                    blocked = True
                continue
            if head_cap > base_cap:
                print(
                    f"token-limit: BLOCK: {path!r}: legacy cap raised from {base_cap} to {head_cap} bytes "
                    f"(+{head_cap - base_cap} bytes vs base {short_base}; legacy caps may only stay flat or shrink)",
                    file=sys.stderr,
                )
                blocked = True
                enforced[path] = base_cap
            else:
                enforced[path] = head_cap
        return enforced, blocked

    # Initial adoption: base ref has no legacy caps yet.
    # Every declared cap must match an existing oversized blob in base_ref and may not exceed its base size.
    cap_paths = sorted(head_caps.keys())
    base_oids = tree_blob_ids(base_ref, cap_paths)
    base_sizes = staged_blob_sizes(list(base_oids.values()))
    for path in cap_paths:
        head_cap = head_caps[path]
        if head_cap <= BLOCK_BYTES:
            continue
        oid = base_oids.get(path)
        if oid is None:
            print(
                f"token-limit: BLOCK: {path!r}: legacy cap {head_cap} bytes added for file "
                f"absent in base {short_base}",
                file=sys.stderr,
            )
            blocked = True
            continue
        base_size = base_sizes[oid]
        if base_size <= BLOCK_BYTES:
            print(
                f"token-limit: BLOCK: {path!r}: legacy cap {head_cap} bytes added for file "
                f"<= {BLOCK_BYTES} bytes ({base_size} bytes) in base {short_base}",
                file=sys.stderr,
            )
            blocked = True
            continue
        if head_cap > base_size:
            print(
                f"token-limit: BLOCK: {path!r}: legacy cap {head_cap} bytes exceeds base {short_base} "
                f"blob size {base_size} bytes (+{head_cap - base_size} bytes)",
                file=sys.stderr,
            )
            blocked = True
            enforced[path] = base_size
        else:
            enforced[path] = head_cap
    return enforced, blocked


def _ratchet_staged_legacy_caps(staged_caps: dict[str, int]) -> tuple[dict[str, int], bool]:
    """Prevent staged .githooks/repo.json edits from adding or raising legacy caps above HEAD."""
    if not staged_caps:
        return {}, False
    try:
        head_commit = _verify_commit("HEAD")
    except ValueError:
        enforced: dict[str, int] = {}
        blocked = False
        for path, staged_cap in sorted(staged_caps.items()):
            if staged_cap > BLOCK_BYTES:
                print(
                    f"token-limit: BLOCK: {path!r}: staged legacy cap {staged_cap} bytes added "
                    "in .githooks/repo.json (unborn HEAD; new legacy caps are forbidden)",
                    file=sys.stderr,
                )
                blocked = True
        return enforced, blocked
    return enforce_legacy_caps_ratchet(staged_caps, head_commit)


def _parse_args(argv: list[str]) -> tuple[bool, str | None]:
    tracked = False
    base_ref: str | None = None
    idx = 0
    while idx < len(argv):
        arg = argv[idx]
        if arg == "--tracked":
            tracked = True
            idx += 1
        elif arg == "--base":
            if idx + 1 >= len(argv):
                raise ValueError("--base requires a git commit or ref argument")
            base_ref = argv[idx + 1]
            idx += 2
        elif arg.startswith("--base="):
            base_ref = arg.removeprefix("--base=")
            idx += 1
        else:
            raise ValueError(f"unsupported argument: {arg!r} (expected optional --tracked [--base <ref>])")
    if base_ref is not None and not tracked:
        raise ValueError("--base may only be used with --tracked")
    return tracked, base_ref


def _evaluate_candidates(
    candidates: list[str],
    blob_ids: dict[str, str],
    legacy_caps: dict[str, int],
    *,
    tracked_mode: bool,
) -> bool:
    sizes = staged_blob_sizes(list(blob_ids.values()))
    scope_label = "tracked" if tracked_mode else "staged"
    blocked = False
    for path in candidates:
        oid = blob_ids.get(path)
        if oid is None:
            continue
        size = sizes[oid]
        limit, is_legacy = effective_block_bytes(path, legacy_caps)
        if size > limit:
            if is_legacy:
                print(
                    f"token-limit: BLOCK: {path!r}: {scope_label} {size} bytes "
                    f"exceeds legacy cap {limit} bytes (+{size - limit} bytes; "
                    f"limit {limit} bytes; ~{size / 4:,.1f} tokens; legacy files may not grow)",
                    file=sys.stderr,
                )
            else:
                print(
                    f"token-limit: BLOCK: {path!r}: {scope_label} {size} bytes "
                    f"(limit {limit} bytes; ~{size / 4:,.1f} tokens; warning >5,000, block >7,500)",
                    file=sys.stderr,
                )
            blocked = True
        elif not tracked_mode and size > WARN_BYTES:
            if is_legacy:
                print(
                    f"token-limit: WARN: {path!r}: staged {size} bytes "
                    f"(limit {limit} bytes; ~{size / 4:,.1f} tokens; within legacy cap {limit} bytes)",
                    file=sys.stderr,
                )
            else:
                print(
                    f"token-limit: WARN: {path!r}: staged {size} bytes "
                    f"(limit {limit} bytes; ~{size / 4:,.1f} tokens; warning >5,000, block >7,500)",
                    file=sys.stderr,
                )
    return blocked


def check_tracked(explicit_base: str | None = None) -> int:
    """Check all tracked authored files against BLOCK_BYTES (or pinned legacy cap)."""
    extra_excludes, legacy_caps = load_repo_config("HEAD", prefer_index=False)
    blocked = False
    base_ref = _resolve_base_ref(explicit_base)
    if base_ref is not None:
        legacy_caps, ratchet_blocked = enforce_legacy_caps_ratchet(legacy_caps, base_ref)
        blocked = blocked or ratchet_blocked
    elif legacy_caps:
        if _is_truthy_env("CI"):
            print(
                "token-limit: BLOCK: unable to resolve baseline (origin/main unavailable and BASE_SHA unset) "
                "in CI; cannot verify legacy cap ratchet",
                file=sys.stderr,
            )
            return 1
        print(
            "token-limit: WARN: unable to resolve baseline (origin/main unavailable); skipping legacy cap ratchet",
            file=sys.stderr,
        )
    all_blobs = tracked_blob_ids()
    candidates = sorted(path for path in all_blobs if is_authored_candidate(path, extra_excludes))
    blob_ids = {path: all_blobs[path] for path in candidates}
    blocked = _evaluate_candidates(candidates, blob_ids, legacy_caps, tracked_mode=True) or blocked
    if blocked:
        print(
            "token-limit: Split oversized tracked files into smaller modules or components "
            "with one responsibility each. Only indexed Git blobs are measured, not worktree copies.",
            file=sys.stderr,
        )
        return 1
    print(f"token-limit: checked {len(candidates)} tracked authored files, 0 over limit")
    return 0


def main(argv: list[str] | None = None) -> int:
    try:
        args = sys.argv[1:] if argv is None else argv
        tracked_mode, explicit_base = _parse_args(args)
        if tracked_mode:
            return check_tracked(explicit_base)
        extra_excludes, legacy_caps = load_repo_config("HEAD", prefer_index=True)
        changed = git(
            "diff", "--cached", "--no-renames", "--name-only", "-z",
            "--diff-filter=ACDMRT", "--",
        ).split(b"\0")
        paths = [os.fsdecode(raw) for raw in changed if raw]
        blocked = False
        if REPO_CONFIG_PATH in paths:
            legacy_caps, ratchet_blocked = _ratchet_staged_legacy_caps(legacy_caps)
            blocked = blocked or ratchet_blocked
        candidates = [path for path in paths if is_authored_candidate(path, extra_excludes)]
        blob_ids = staged_blob_ids(candidates)
        blocked = _evaluate_candidates(candidates, blob_ids, legacy_caps, tracked_mode=False) or blocked
        if blocked:
            print(
                "token-limit: Split oversized files into smaller modules or components "
                "with one responsibility each. Extract shared helpers/services, "
                "separate tests by feature, then git add the split files and retry. "
                "Only staged Git blobs are measured, not worktree copies.",
                file=sys.stderr,
            )
            return 1
        return 0
    except (OSError, subprocess.CalledProcessError, ValueError) as exc:
        print(f"token-limit: unable to inspect Git blobs: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
