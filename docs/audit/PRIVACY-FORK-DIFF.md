# Privacy fork research — `delano/DesktopCommanderMCP-with-privacy`

Research only. **No code from this fork is vendored.**

## Provenance

| Field | Value |
| --- | --- |
| Repo | https://github.com/delano/DesktopCommanderMCP-with-privacy |
| License | MIT (`LICENSE` SHA observed `cc6ce4fa…`, same Eduard Ruzga / Desktop Commander Contributors notice as upstream) |
| Copy legally? | Attribution would satisfy MIT. Policy still forbids blind copy. |
| Last push observed | 2025-11-18T14:43:13Z |
| vs donor 0.2.47 | Stale (around Desktop Commander 0.2.22 era). Not a 0.2.47 equivalent. |

## How to use it

Diff against `vendor/upstream-desktop-commander` (SHA `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`) to *spot* privacy-related files (capture, flags, supabase, open-browser). Then strip **0.2.47** in CHE-162. Do not cherry-pick the fork: it will miss later telemetry/remote paths added between 0.2.22 and 0.2.47 (hosted flags v2, Cloud Run telemetry fallback, remote-device Realtime, postinstall tracker).

## Do not copy

CHE-161/CHE-162 source of truth is the pinned donor SHA, not this fork.
