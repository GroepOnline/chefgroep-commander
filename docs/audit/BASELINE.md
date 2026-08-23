# CHE-161 baseline

Donor pin, tests, and strip plan. Production Desktop Commander was **not** changed.

## Pin

See `docs/audit/UPSTREAM-PIN.md` and `upstream.lock.json`.

- `wonderwhy-er/DesktopCommanderMCP` tag `v0.2.47`
- SHA `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`
- npm `@wonderwhy-er/desktop-commander@0.2.47` (`gitHead` matches)
- MIT notice: `LICENSES/DesktopCommanderMCP-MIT.txt`
- Snapshot: `vendor/upstream-desktop-commander/` via `scripts/import-upstream.sh`

Laptop install reports the same **0.2.47**. It remains the live process; this repo does not replace it.

## Evidence index

| Artifact | Role |
| --- | --- |
| `docs/audit/COMPONENT-INVENTORY.md` | KEEP/REWRITE/REMOVE/INVESTIGATE |
| `docs/audit/REMOVAL-MANIFEST.json` | machine-readable strip list |
| `docs/audit/EGRESS.md` | network map |
| `docs/audit/SECURITY-FINDINGS.md` | P0–P2 |
| `docs/audit/PRIVACY-FORK-DIFF.md` | research-only fork |
| `docs/adr/ADR-0001` … `ADR-0005` | architecture |
| `tests/golden/*` | useful behavior + Commander invariants |
| `tests/egress/*` | unexpected destination fail-closed |
| `tests/provenance/*` | license/SHA |

## Golden vs invariant

Useful workflows covered by first-party harness (`tests/golden/lib`) so we do not golden-pin donor bugs:

- one-shot exec, timeout, cancel, incremental stdout
- persistent cwd, env allowlist
- file read/write, unique edit, stale hash fail
- recursive regex search without `rg`
- config load with explicit allowlist

Donor **current** (dangerous) behavior is locked as text in `donor-current-behavior.test.mjs` so CHE-162/166 cannot “fix” docs without noticing:

- empty `allowedDirectories` = full fs
- `{...process.env}` inheritance
- telemetry default on

## Production declaration

No uninstall, restart, reconfigure, port change, Cloudflare/Tailscale/Kater/ChefShare/Brain production mutation was performed in this lane.

## CHE-162 entry

Strip telemetry, flags, remote/Supabase, browser promo, PDF/Excel/UI, external `rg`, postinstall phone-home. Re-run egress tests until unexpected runtime hosts = none.
