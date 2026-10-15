# Migration

Migration has two distinct meanings: replacing donor-derived implementation behind stable contracts, and safely changing an installed runtime. The first can be proven in source tests; the second needs device-specific evidence.

## Donor boundary

`upstream.lock.json` and `docs/UPSTREAM-BASELINE.md` pin Desktop Commander MCP 0.2.47 at `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`. `vendor/upstream-desktop-commander/` is behavioral and licensing evidence. `packages/mcp-compat/` retains selected compatibility behavior, with upstream notices in `THIRD_PARTY.md` and `LICENSES/DesktopCommanderMCP-MIT.txt`.

Removed donor concerns include hosted remote/Supabase coupling, telemetry callbacks, external ripgrep installation and rich document/UI helpers in the headless core. Native search, first-party HTTP transport, transactional files and optional adapter-shaped ingress replace selected responsibilities. Upstream changes are advisory inputs, never automatic merges.

## Installed state

`docs/MIGRATION.md` distinguishes artifact, configuration and durable state. Secrets need explicit export/import consent. Replacement-device imports drop identity fields; live processes are not restored on another machine merely by copying a ledger.

A previous first-party artifact is the normal release rollback target. Vendor fallback exists only within the documented canary context. Device current/previous pointers, installed digests and loaded gateway identity must agree before promotion.

## Runtime acceptance

`docs/CANARY.md` and `docs/VENDOR-REPLACEMENT-AND-ROLLOUT.md` describe canary, rollback and retirement evidence. A stopped vendor service is insufficient if active workloads still descend from vendor-owned process trees. Conversely, ancestry alone is not proof of an active dependency. Qualify process ownership and recovery behavior before stopping anything.

This wiki does not attest that vendor retirement is complete. Historical rollout reports remain dated evidence. See [deployment](../deployment.md), [daemon](../packages/commanderd.md) and [lore](../lore.md).
