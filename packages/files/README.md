# `@chefgroep/commander-files`

Transactional filesystem engine for ChefGroep Commander (CHE-165).

Not live Desktop Commander. Tests and runtime state use isolated tmp dirs. The store refuses `~/.claude-server-commander` and `~/.desktop-commander-device`.

## Writes

1. Check `allowedDirectories` (empty = deny all).
2. Optional `expected_hash` optimistic concurrency (stale writer fails).
3. Surgical edits require an exact occurrence count (default 1).
4. `dryRun` returns a diff and does not write or snapshot.
5. Content-addressed pre-image snapshot, then temp file + fsync + atomic rename + parent fsync where supported.

Successful applied mutations return a non-null `snapshot_id` and a `files_changed` manifest (`path`, `op`, `hash`).

## Workspace transaction search

The `machine.workspace` `search` action searches Git-inventoried files after
workspace path and read-policy checks. Each candidate is opened once, validated
as a regular file through that descriptor, and read into at most 512 KiB plus
one overflow byte. Short reads continue within that bound; a file exceeding it,
including growth during the read, contributes no matches. The descriptor closes
on success, rejection and failure. Binary-file and result-count limits remain.

Where Node exposes `O_NOFOLLOW` and `O_NONBLOCK`, the leaf open refuses symlink
substitution and does not wait for a substituted FIFO. This does not make parent
directory traversal atomic or provide a snapshot of concurrently edited content.
The workspace root and parent directories must remain trusted and stable during
the operation. Platforms without those flags retain the byte bound and descriptor
type check, but do not gain the same leaf-substitution guarantees; no Windows ACL
or hostile-writer isolation guarantee is implied.

## General content search

General recursive content search is **not** implemented in this package. CHE-213 makes embedded Rust search in `commanderd` authoritative whenever native Commander is configured. mcp-compat validates the requested root against `allowedDirectories` and then delegates to `commanderd search-json`; the in-process Node walker remains an explicit compatibility fallback only when native Commander is not configured. No `@vscode/ripgrep` or external `rg` binary.

## Laptop `joep`

No `cargo` / `rustc`. This package is JS ESM, like `packages/protocol` and `packages/audit`.
