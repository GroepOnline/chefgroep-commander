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

## Search

Search is **not** implemented here. mcp-compat keeps the TRANSITIONAL in-process Node walker (ADR-0004). Embedded Rust search in `commanderd` is a CHE-165 remainder until platform/CI builds the daemon. Do not delete the JS fallback.

## Laptop `joep`

No `cargo` / `rustc`. This package is JS ESM, like `packages/protocol` and `packages/audit`.
