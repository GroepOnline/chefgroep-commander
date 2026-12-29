#!/usr/bin/env python3
"""Bound the size of hand-maintained, agent-editable files in Git's index.

Shared .githooks kit v1.0.0: inspects staged Git blobs (never worktree copies)
and excludes lockfiles, generated directories, binary assets, and optional
repository-specific paths declared in `.githooks/repo.json` (`token_limit_exclude`).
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


def _normalize_path(path: str) -> str:
    return path.replace("\\", "/").removeprefix("./").rstrip("/")


def load_repo_config() -> tuple[frozenset[str], dict[str, int]]:
    try:
        raw_bytes = git("show", "HEAD:.githooks/repo.json")
        data = json.loads(raw_bytes.decode("utf-8"))
    except (OSError, subprocess.CalledProcessError, UnicodeDecodeError, ValueError):
        return frozenset(), {}
    if not isinstance(data, dict):
        return frozenset(), {}

    raw_excludes = data.get("token_limit_exclude")
    excludes: frozenset[str] = frozenset()
    if isinstance(raw_excludes, list):
        excludes = frozenset(
            normalized
            for item in raw_excludes
            if isinstance(item, str)
            for normalized in (_normalize_path(item),)
            if normalized
        )

    raw_caps = data.get("token_limit_legacy_caps")
    legacy_caps: dict[str, int] = {}
    if raw_caps is not None:
        if not isinstance(raw_caps, dict):
            raise ValueError("token_limit_legacy_caps in .githooks/repo.json must be an object")
        for key, value in raw_caps.items():
            if not isinstance(key, str) or not isinstance(value, int) or isinstance(value, bool) or value <= 0:
                raise ValueError(f"invalid token_limit_legacy_caps entry for {key!r}: {value!r}")
            normalized = _normalize_path(key)
            if normalized:
                legacy_caps[normalized] = value

    return excludes, legacy_caps


def load_repo_exclusions() -> frozenset[str]:
    excludes, _ = load_repo_config()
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


def git(*args: str, literal_paths: bool = False, stdin: bytes | None = None) -> bytes:
    command = ["git"]
    if literal_paths:
        command.append("--literal-pathspecs")
    command.extend(args)
    return subprocess.check_output(command, input=stdin, stderr=subprocess.PIPE)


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


def tracked_blob_ids() -> dict[str, str]:
    entries = git("ls-files", "--stage", "-z")
    return _parse_ls_files_stage(entries)


def staged_blob_id(path: str) -> str | None:
    return staged_blob_ids([path]).get(path)


def staged_blob_sizes(oids: list[str]) -> dict[str, int]:
    unique_oids = list(dict.fromkeys(oids))
    if not unique_oids:
        return {}
    payload = ("\n".join(unique_oids) + "\n").encode("ascii")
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


def _parse_args(argv: list[str]) -> bool:
    tracked = False
    for arg in argv:
        if arg == "--tracked":
            tracked = True
        else:
            raise ValueError(f"unsupported argument: {arg!r} (expected optional --tracked)")
    return tracked


def main(argv: list[str] | None = None) -> int:
    try:
        args = sys.argv[1:] if argv is None else argv
        tracked_mode = _parse_args(args)
        extra_excludes, legacy_caps = load_repo_config()
        if tracked_mode:
            all_blobs = tracked_blob_ids()
            candidates = sorted(path for path in all_blobs if is_authored_candidate(path, extra_excludes))
            blob_ids = {path: all_blobs[path] for path in candidates}
        else:
            changed = git("diff", "--cached", "--no-renames", "--name-only", "-z",
                          "--diff-filter=ACDMRT", "--").split(b"\0")
            paths = [os.fsdecode(raw) for raw in changed if raw]
            candidates = [path for path in paths if is_authored_candidate(path, extra_excludes)]
            blob_ids = staged_blob_ids(candidates)
        sizes = staged_blob_sizes(list(blob_ids.values()))
        blocked = False
        scope_label = "tracked" if tracked_mode else "staged"
        for path in candidates:
            oid = blob_ids.get(path)
            if oid is None:
                continue
            size = sizes[oid]
            limit, is_legacy = effective_block_bytes(path, legacy_caps)
            if size > limit:
                if is_legacy:
                    print(f"token-limit: BLOCK: {path!r}: {scope_label} {size} bytes "
                          f"exceeds legacy cap {limit} bytes (+{size - limit} bytes; "
                          f"legacy files may not grow)",
                          file=sys.stderr)
                else:
                    print(f"token-limit: BLOCK: {path!r}: {scope_label} {size} bytes "
                          f"(~{size / 4:,.1f} tokens; warning >5,000, block >7,500)",
                          file=sys.stderr)
                blocked = True
            elif not tracked_mode and size > WARN_BYTES:
                if is_legacy:
                    print(f"token-limit: WARN: {path!r}: staged {size} bytes "
                          f"(~{size / 4:,.1f} tokens; within legacy cap {limit} bytes)",
                          file=sys.stderr)
                else:
                    print(f"token-limit: WARN: {path!r}: staged {size} bytes "
                          f"(~{size / 4:,.1f} tokens; warning >5,000, block >7,500)",
                          file=sys.stderr)
        if blocked:
            print("token-limit: Split oversized files into smaller modules or components "
                  "with one responsibility each. Extract shared helpers/services, "
                  "separate tests by feature, then git add the split files and retry. "
                  "Only indexed Git blobs are measured, not worktree copies.",
                  file=sys.stderr)
            return 1
        return 0
    except (OSError, subprocess.CalledProcessError, ValueError) as exc:
        print(f"token-limit: unable to inspect Git blobs: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
