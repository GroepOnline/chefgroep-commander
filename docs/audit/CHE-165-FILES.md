# CHE-165 files evidence

Issue: [CHE-165](https://linear.app/chefgroepp/issue/CHE-165/commander-m1-transactional-file-engine-embedded-search-and)

Stacked on CHE-164 (`8b59632`, draft PR #5), which is stacked on CHE-163 (`b13a42e`, draft PR #4). Does not replace live Desktop Commander. No gateway (CHE-167). Native compilation was not part of this historical lane. Isolated HOME/tmp only.

## Landed

| Piece | Where |
| --- | --- |
| Transactional engine | `packages/files/` (temp + fsync + atomic rename + parent fsync where supported) |
| `expected_hash` / occurrence / dry-run | `FileEngine.write` / `FileEngine.edit` |
| Content-addressed snapshots + selective/full revert | `packages/files/src/snapshot.js` |
| mcp-compat write/edit seam | `filesystem.ts`, `edit.ts`, handlers; `wrapFileWrite` / `wrapFileEdit` / `wrapSnapshotRevert` |
| Tests | `tests/files/*.test.mjs` (wired into `npm test` + CI) |
| Search at time of CHE-165 | TRANSITIONAL Node `search-manager.ts` |
| Rust stubs at time of CHE-165 | `crates/commanderd/src/search.rs`, `snapshot.rs` (source only) |

## Invariants checked

- Stale `expected_hash` fails closed; original file unchanged.
- Non-unique surgical edit fails closed.
- Dry-run returns a diff and does not write or allocate `snapshot_id`.
- Applied mutations return non-null `snapshot_id` and `files_changed` with content hash.
- Injected crash before rename preserves the original file.
- Full revert restores pre-image; selective revert restores only named paths.
- Empty `allowedDirectories` remains fail-closed.
- Snapshot/engine paths refuse live Desktop Commander home state dirs.
- Search has no `@vscode/ripgrep` and no `rg` spawn.

## Historical remainder status

At CHE-165 landing time, embedded Rust search was not implemented. That remainder is superseded by CHE-213: native `commanderd search-json` is now the authoritative search path when native Commander is configured, while the Node walker remains only a compatibility fallback. Snapshot ownership is a separate seam.

Native snapshot ownership now has a device-local `commanderd` store: it captures content-addressed pre-images, persists `snap_…` manifests with crash-safe writes, reports `files_changed`, and performs full or path-selective reversible reverts within explicit canonical roots. The Node file engine remains the compatibility path and has not been removed, so this lands the native snapshot seam without marking CHE-165 fully complete.
