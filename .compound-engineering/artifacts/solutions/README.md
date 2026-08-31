# Documented solutions

Learnings from verified Commander bugs and design traps. YAML frontmatter uses `module`, `tags`, `problem_type`.

Capture with `/ce-compound` after a real fix. Refresh with `/ce-compound-refresh`.

- `architecture-patterns/revive-stale-node-packages-onto-live-commander-contracts.md` — revive stale Node packages in place onto protocol identity and durable audit_id. HTTP catalog stays three names. ScreenshotResult stays device-only. Opened in [PR #40](https://github.com/GroepOnline/chefgroep-commander/pull/40) (unmerged as of this writing).
- `tooling-decisions/ce-work-engine-is-not-cursor-grok.md` — yaml `grok` is grok-cli, not Cursor Grok.
- `conventions/merge-gate-is-not-review-decision-or-combined-status.md` — merge latch is merge-gate check-run plus exact-head APPROVE, not GraphQL `reviewDecision` or combined commit status.

Product incidents (search-core walk, screenshot hop-auth, Daytona destroy) still belong in their own captures after those PRs land. They are not the revive learning.
