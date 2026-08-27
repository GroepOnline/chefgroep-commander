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

Search is **not** implemented in this package. CHE-213 makes embedded Rust search in `commanderd` authoritative whenever native Commander is configured. mcp-compat validates the requested root against `allowedDirectories` and then delegates to `commanderd search-json`; the in-process Node walker remains an explicit compatibility fallback only when native Commander is not configured. No `@vscode/ripgrep` or external `rg` binary.

## Laptop `joep`

No `cargo` / `rustc`. This package is JS ESM, like `packages/protocol` and `packages/audit`.
