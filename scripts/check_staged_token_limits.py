#!/usr/bin/env python3
"""Bound the size of hand-maintained, agent-editable files in Git's index.

Inspects staged Git blobs (never worktree copies) and excludes lockfiles,
generated directories, binary assets, and auto-generated graph artifacts.
Warns above 20,000 bytes (~5,000 tokens) and blocks above 30,000 bytes (~7,500 tokens).
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import PurePosixPath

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
GENERATED_FILES = frozenset({
    "docs/graph/agent-graph.json",
    "docs/graph/agent-graph.dot",
    "docs/graph/agent-graph.html",
    "wiki/Agent-Graph.md",
    "wiki/Code-Graph.md",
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


def is_authored_candidate(path: str) -> bool:
    """Exclude known non-agent outputs, then allow conventional editable text."""
    normalized = path.replace("\\", "/")
    parts = PurePosixPath(normalized).parts
    if not parts:
        return False
    name = parts[-1].lower()
    if normalized in GENERATED_FILES:
        return False
    if any(part.lower() in GENERATED_DIRS or part.lower().endswith(".egg-info") for part in parts[:-1]):
        return False
    if name in LOCK_NAMES or name.endswith((".lock", ".lockb", "-lock.json", ".lock.json")):
        return False
    if name.endswith((".generated.ts", ".generated.tsx", ".generated.js", ".generated.py", ".g.dart",
                      ".pb.go", "_pb2.py", "_pb2_grpc.py", ".min.js", ".min.css")):
        return False
    suffix = PurePosixPath(name).suffix
    return suffix not in BINARY_SUFFIXES and (suffix in AUTHORED_SUFFIXES or name in AUTHORED_NAMES)


def git(*args: str, cwd: str | None = None, input_bytes: bytes | None = None) -> bytes:
    return subprocess.check_output(
        ["git", *args],
        cwd=cwd,
        input=input_bytes,
        stderr=subprocess.PIPE,
    )


def load_staged_blob_ids(repo_root: str) -> dict[str, str]:
    """Load all stage-0 regular-file blob OIDs from Git's index in a single call."""
    entries = git("ls-files", "--full-name", "--stage", "-z", cwd=repo_root)
    blob_ids: dict[str, str] = {}
    for entry in entries.split(b"\0"):
        if not entry:
            continue
        metadata, separator, recorded_path = entry.partition(b"\t")
        if not separator:
            continue
        mode, object_id, stage = metadata.decode("ascii").split()
        if stage == "0" and mode in ("100644", "100755"):
            blob_ids[os.fsdecode(recorded_path)] = object_id
    return blob_ids


def staged_blob_sizes(oids: list[str], repo_root: str) -> dict[str, int]:
    """Resolve blob byte sizes in a single batched git cat-file call."""
    if not oids:
        return {}
    unique_oids = list(dict.fromkeys(oids))
    payload = "\n".join((*unique_oids, "")).encode("ascii")
    output = git(
        "cat-file",
        "--batch-check=%(objecttype) %(objectsize)",
        cwd=repo_root,
        input_bytes=payload,
    )
    lines = output.splitlines()
    if len(lines) != len(unique_oids):
        raise ValueError("unexpected git cat-file --batch-check output length")
    sizes: dict[str, int] = {}
    for oid, raw_line in zip(unique_oids, lines):
        parts = raw_line.decode("ascii").split()
        if len(parts) == 2 and parts[0] == "blob":
            sizes[oid] = int(parts[1])
    return sizes


def main() -> int:
    try:
        repo_root = os.fsdecode(git("rev-parse", "--show-toplevel").rstrip(b"\r\n"))
        changed = git("diff", "--cached", "--no-renames", "--name-only", "-z",
                      "--diff-filter=ACDMRT", "--", cwd=repo_root).split(b"\0")
        candidates = [
            path for raw in changed if raw
            if is_authored_candidate(path := os.fsdecode(raw))
        ]
        if not candidates:
            return 0
        blob_ids = load_staged_blob_ids(repo_root)
        candidate_oids = [
            (path, blob_ids[path]) for path in candidates if path in blob_ids
        ]
        sizes = staged_blob_sizes([oid for _, oid in candidate_oids], repo_root)
        blocked = False
        for path, oid in candidate_oids:
            size = sizes.get(oid)
            if size is None or size <= WARN_BYTES:
                continue
            level = "BLOCK" if size > BLOCK_BYTES else "WARN"
            print(f"token-limit: {level}: {path!r}: staged {size} bytes "
                  f"(~{size / 4:,.1f} tokens; warning >5,000, block >7,500)",
                  file=sys.stderr)
            blocked |= size > BLOCK_BYTES
        if blocked:
            print("token-limit: Split oversized files into smaller modules or components "
                  "with one responsibility each. Extract shared helpers/services, "
                  "separate tests by feature, then git add the split files and retry. "
                  "Only staged Git blobs are measured, not worktree copies.",
                  file=sys.stderr)
            return 1
        return 0
    except (OSError, subprocess.CalledProcessError, ValueError) as exc:
        print(f"token-limit: unable to inspect staged Git blobs: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
