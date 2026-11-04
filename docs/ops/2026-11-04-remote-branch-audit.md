# Remote branch audit — 4 November 2026

Post-v0.3.6 audit of all 34 non-main remote heads (30 removed, 4 retained).
Squash merges make ancestry/ahead-behind misleading, so each branch was
classified on exact head SHA + per-file blob presence in main history +
semantic marker checks (`git merge-tree` conflicts treated as a signal, not
proof of unique work).

Recovery: every PR-linked head persists as `refs/pull/<n>/head` on GitHub.
Non-PR head SHAs were recorded at classification time in the 4 Nov audit
transcript and the `1GR-599` issue comment; fetched objects persist locally
until `git gc` prunes them.

## Removed (30) — fully integrated, superseded, or dead

| Branch | Disposition |
|---|---|
| `pr-214`, `pr-215`, `pr-215-fresh`, `archive/pr-215-fresh-20261021`, `feat/cua-spaces-mcp-transport` | CUA Spaces transport integrated via merged #215/#216 and further evolved in main |
| `pr-216`, `pr-216-fresh` | Same docs/content already in main |
| `pr-219`, `jules-dependabot` | `.factory/` tree no longer in main; dead code |
| `pr-223-fresh` | Superseded by #223 fix already in main |
| `pr-224` | Integrated |
| `pr-225-fresh`, `pr-225-rebase` | Superseded by #225 |
| `pr-233-rebase` | Superseded by #233 (Pendo analytics preflight, merged) |
| `fix/commander-oauth-public-origin-20261030` | Public-origin fix live in main (#243) |
| `fix/security-unused-donor-dependencies-20261025` | #232 merged |
| `fix/jobs-validate-stdin-before-spawn-20261025` | #231 merged (blob-verified) |
| `fix/follow-redirects-ghsa` | Superseded; #247 closed, dep no longer used |
| `fix/plugin-oauth-cimd-scopes`, `fix/normalize-chatgpt-app-ids` | CIMD scope + app-id normalization in main (#223 + #275) |
| `fix/space-command-caller-isolation-20261021` | Caller isolation already in main (per-caller OAuth identity, `payload-v1`) |
| `docs/ce-solutions-graph-merge-workflow-creds` | Docs-only, superseded |
| `automation/commander-graph-35cc624e25ec` | Generated graph output, stale |
| `cursor6/pre-push-gate` | Hook changes integrated |
| `main-6421615…` | Main snapshot, fully contained |
| `test-mcpcf-fix` | Stale test scratch |
| `ci/oci-fallback*` (3 heads) | OCI fallback work landed in CI scripts |
| `fix/hono-node-server-ghsa-rmxm` | Pruned earlier; #274 merged |

## Retained

| Branch | Reason |
|---|---|
| `ci-failure-ledger` | Live data branch consumed by `.github/workflows/ci-failure-ledger.yml` |
| `feat/complete-commander-release-bundles-20261020` | Complete but never-wired release-bundle feature; kept as decision point |
| `security/agent-findings-20261028` | Audit trail; unique fixes salvaged to `fix/agent-findings-salvage-20261104` (PR #286) |
| `fix/agent-findings-salvage-20261104` | Active PR #286 (`1125fa5`) |

## Salvaged into PR #286

- `crates/commanderd/src/process.rs` — process-group/descendant kill on job
  cleanup (`cce85001`) + Rust regression test.
- `crates/commanderd/src/search.rs` — per-file byte cap in native search
  (`e75d7fb4`) + cap tests (47/47 commanderd suite green).
- `packages/jobs/src/native-search.js` — `maxFileBytes` normalization
  bridge + JS test.
- `packages/files` canonical containment (`716bb599/81c9393a`) was **not**
  ported: `assertCanonicalAllowed` exists on the branch but is unwired and the
  facade already enforces realpath containment; wiring the engine-level check
  is a separate follow-up.
