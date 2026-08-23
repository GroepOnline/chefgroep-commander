# CHE-163 protocol evidence

Issue: [CHE-163](https://linear.app/chefgroepp/issue/CHE-163/commander-m1-versioned-protocol-structured-results-and-tamper-evident)

Stacked on CHE-162 (`2c51251`). Does not replace live Desktop Commander. No Tailscale/Cloudflare, no durable PTY rewrite, no transactional files, no Kater tools.

## Landed

| Piece | Where |
| --- | --- |
| Versioned types + address parser | `packages/protocol/` (`chefgroep.commander.protocol.v1`) |
| JSON schema | `packages/protocol/schema/v1.json` |
| Rust name stubs (no cargo on `joep`) | `crates/protocol/src/lib.rs` |
| Narrative | `docs/protocol/v1.md` |
| Hash-chained SQLite audit + FTS5 redaction + checkpoint | `packages/audit/` |
| mcp-compat seam (`write_file`, `start_process`) | `packages/mcp-compat/src/protocol-adapter.js` |
| Tests | `tests/protocol/`, `tests/audit/` (wired into `npm test`) |

## Invariants checked

- Address is `device_id/session_id/job_id`. PID-only routes throw.
- `RunResult` carries bounded windows, cursors, blob refs, `snapshot_id`, `audit_id`.
- SQLite is documented as **not** append-only; triggers + hash chain detect a bit-flipped row.
- FTS5 hits redacted summaries and misses raw stdout / credential-shaped tokens.
- Audit DB path refuses `~/.claude-server-commander` and `~/.desktop-commander-device`.
- mcp-compat still fail-closed on empty `allowedDirectories` and still uses the child-env allowlist.
- `server.ts` did not gain new vendor tools.

## Explicitly not in this lane

CHE-164 durable PTY, CHE-165 transactional files/search/snapshots, CHE-167 gateway transport, CHE-168 Kater/ChefShare/Brain activation.
