# Desktop Commander code provenance: exact-source audit

**Snapshot 19 September 2026:** Chef Commander `main@221e360ae77a62e6a8cb512041564a171dea8745`; donor `wonderwhy-er/DesktopCommanderMCP@9bd8422dd676d5ab93d977bcdcafb3ec58788bd3` (tag `v0.2.47`, MIT). This is an engineering provenance report, not legal advice and not an assertion that copied code is executing in the current installed release.

## Research question and four different denominators

**Q1: How much upstream is preserved as an archival copy?** A shallow checkout at the pinned upstream tag contains 301 Git-tracked files. Of these, 288 are byte-identical to the files under `vendor/upstream-desktop-commander/`, 13 are omitted, no shared paths differ, and Commander adds one `PROVENANCE.txt`. Vendor is a reproducible reference snapshot, not proof of runtime incorporation. The thirteen omissions include `.claude/settings.local.json`, marketing assets and a generated test fixture. `vendor/` itself contains 289 files including the provenance record. See [`upstream.lock.json`](../../upstream.lock.json), [`PROVENANCE.txt`](../../vendor/upstream-desktop-commander/PROVENANCE.txt) and [`THIRD_PARTY.md`](../../THIRD_PARTY.md).

**Q2: How much unchanged donor code occurs in first-party runtime source outside vendor?** The below scanner found **4,863 of 22,338 substantive source lines (21.77%)**, across 152 checked JS/TS/Rust runtime files. 13 whole files are byte-identical, 34 runtime files have a same-relative donor file and 32 have qualifying exact donor blocks. 4,856 lines matched their same-relative donor's contiguous blocks; moved cross-file blocks contribute the rest after line-level de-duplication. The detector ignores empty lines and lines consisting solely of trivial brace/punctuation. Thus 21.77% is a conservative exact-unchanged-content measure in a defined scope, not a total intellectual-property derivation score.

**Q3: Where is copying concentrated?** Every qualifying line match is in `packages/mcp-compat/src/`: **4,863 / 6,565 substantive lines (74.07%)**. All other scoped modules returned zero qualifying multi-line exact donor blocks. A zero here means *no matches to this threshold*, not a proof of independent design or no borrowing. The compatibility TypeScript sources are transitional/source-only per [`packages/mcp-compat/README.md`](../../packages/mcp-compat/README.md). Its separate [`bin/commander-stdio.mjs`](../../packages/mcp-compat/bin/commander-stdio.mjs) forwards to the first-party gateway and must not be equated with executing legacy `src/server.ts`.

**Q4: What proportion of the deployed binary/process is copied?** **Not established.** Exact runtime bytes, package assembly, reachability and control flow need release-artifact and process inspection; LOC is not weighted by executions. Vendor Desktop Commander still runs as a separate process on Jan and AWS on 19 September, while first-party v0.2.3 also runs. Those vendor processes are not code embedded in the first-party artifact.

## Reproduction and decision thresholds

Execute `python3 scripts/provenance-forensics.py` at the exact main SHA. The script reads only committed files, scans `packages/*/src` and `crates/*/src` with `.js/.mjs/.cjs/.ts/.tsx/.rs`, excludes donor itself, tests, scripts, docs, deploy, vendored deps and build outputs. Exact files require identical bytes. Same-relative file sequences require at least 3 exactly equal contiguous source lines and at least 75 nontrivial characters. Cross-file discovery hashes seven consecutive exactly equal lines containing at least five substantive lines and 140 characters. Duplicates count once per Commander source line. Per-file source start/donor start/length coordinates and diagnostics are in [`docs/audit/2026-09-19-provenance-forensics.json`](../audit/2026-09-19-provenance-forensics.json).

**Coverage limitations:** formatting, renamed variables, reordered code and translated JS to Rust can evade exact matching; identical routine boilerplate can be a false-positive ownership inference. The adjacent `similarity_lines` field is a line-sequence diagnostic, not percentage of copyright or origin. Git commit chronology, semantic AST and deployed reachable-code analysis were not completed; classify those origins as *unresolved*, not *original*. This report does not assert that legal licensing requirements differ for identical vs modified derived files.

## Package-level source audit

| Package/crate | Scoped source files | Substantive lines | Exact matched lines | Matched fraction | Exact files |
|---|---:|---:|---:|---:|---:|
| `crates/commanderd` | 7 | 3,632 | 0 | 0.00% | 0 |
| `crates/protocol` | 1 | 82 | 0 | 0.00% | 0 |
| `packages/audit` | 3 | 399 | 0 | 0.00% | 0 |
| `packages/evidence` | 1 | 181 | 0 | 0.00% | 0 |
| `packages/execution` | 5 | 818 | 0 | 0.00% | 0 |
| `packages/execution-workspace` | 1 | 158 | 0 | 0.00% | 0 |
| `packages/files` | 12 | 1,028 | 0 | 0.00% | 0 |
| `packages/gateway` | 12 | 2,525 | 0 | 0.00% | 0 |
| `packages/ingress` | 3 | 111 | 0 | 0.00% | 0 |
| `packages/ingress-openai-tunnel` | 11 | 835 | 0 | 0.00% | 0 |
| `packages/jobs` | 21 | 1,933 | 0 | 0.00% | 0 |
| `packages/mcp-compat` | 38 | 6,565 | 4,863 | 74.07% | 13 |
| `packages/policy` | 11 | 1,019 | 0 | 0.00% | 0 |
| `packages/protocol` | 8 | 766 | 0 | 0.00% | 0 |
| `packages/screen` | 2 | 346 | 0 | 0.00% | 0 |
| `packages/targets` | 11 | 1,479 | 0 | 0.00% | 0 |
| `packages/tasks` | 5 | 461 | 0 | 0.00% | 0 |

## Whole files copied byte for byte (all 13)

- `packages/mcp-compat/src/bootstrap.ts` ← `vendor/upstream-desktop-commander/src/bootstrap.ts`
- `packages/mcp-compat/src/config.ts` ← `vendor/upstream-desktop-commander/src/config.ts`
- `packages/mcp-compat/src/custom-stdio.ts` ← `vendor/upstream-desktop-commander/src/custom-stdio.ts`
- `packages/mcp-compat/src/tools/mime-types.ts` ← `vendor/upstream-desktop-commander/src/tools/mime-types.ts`
- `packages/mcp-compat/src/types/caffeinate.d.ts` ← `vendor/upstream-desktop-commander/src/types/caffeinate.d.ts`
- `packages/mcp-compat/src/utils/lineEndingHandler.ts` ← `vendor/upstream-desktop-commander/src/utils/lineEndingHandler.ts`
- `packages/mcp-compat/src/utils/logger.ts` ← `vendor/upstream-desktop-commander/src/utils/logger.ts`
- `packages/mcp-compat/src/utils/process-detection.ts` ← `vendor/upstream-desktop-commander/src/utils/process-detection.ts`
- `packages/mcp-compat/src/utils/system-info.ts` ← `vendor/upstream-desktop-commander/src/utils/system-info.ts`
- `packages/mcp-compat/src/utils/toolHistory.ts` ← `vendor/upstream-desktop-commander/src/utils/toolHistory.ts`
- `packages/mcp-compat/src/utils/unsupportedParams.ts` ← `vendor/upstream-desktop-commander/src/utils/unsupportedParams.ts`
- `packages/mcp-compat/src/utils/withTimeout.ts` ← `vendor/upstream-desktop-commander/src/utils/withTimeout.ts`
- `packages/mcp-compat/src/version.ts` ← `vendor/upstream-desktop-commander/src/version.ts`

## Modified files with donor origins: measurable evidence

These matches are exact unchanged substantive lines within a file that can also have substantial first-party edits. A high score for server/schema/terminal means compatibility is not a clean rewrite. A low score for filesystem/search means the file was substantially changed, but we do not infer independently authored behavior without semantic and history evidence.

| Commander file | Pinned donor path | Matched / substantive | Entire file identical? |
|---|---|---:|---|
| `packages/mcp-compat/src/command-manager.ts` | `vendor/upstream-desktop-commander/src/command-manager.ts` | 179/184 | No |
| `packages/mcp-compat/src/config-field-definitions.ts` | `vendor/upstream-desktop-commander/src/config-field-definitions.ts` | 40/42 | No |
| `packages/mcp-compat/src/config-manager.ts` | `vendor/upstream-desktop-commander/src/config-manager.ts` | 248/256 | No |
| `packages/mcp-compat/src/error-handlers.ts` | `vendor/upstream-desktop-commander/src/error-handlers.ts` | 9/10 | No |
| `packages/mcp-compat/src/handlers/edit-search-handlers.ts` | `vendor/upstream-desktop-commander/src/handlers/edit-search-handlers.ts` | 6/9 | No |
| `packages/mcp-compat/src/handlers/filesystem-handlers.ts` | `vendor/upstream-desktop-commander/src/handlers/filesystem-handlers.ts` | 3/103 | No |
| `packages/mcp-compat/src/handlers/index.ts` | `vendor/upstream-desktop-commander/src/handlers/index.ts` | 5/5 | No |
| `packages/mcp-compat/src/handlers/process-handlers.ts` | `vendor/upstream-desktop-commander/src/handlers/process-handlers.ts` | 17/22 | No |
| `packages/mcp-compat/src/handlers/search-handlers.ts` | `vendor/upstream-desktop-commander/src/handlers/search-handlers.ts` | 173/181 | No |
| `packages/mcp-compat/src/handlers/terminal-handlers.ts` | `vendor/upstream-desktop-commander/src/handlers/terminal-handlers.ts` | 37/53 | No |
| `packages/mcp-compat/src/index.ts` | `vendor/upstream-desktop-commander/src/index.ts` | 19/53 | No |
| `packages/mcp-compat/src/search-manager.ts` | `vendor/upstream-desktop-commander/src/search-manager.ts` | 27/286 | No |
| `packages/mcp-compat/src/server.ts` | `vendor/upstream-desktop-commander/src/server.ts` | 947/977 | No |
| `packages/mcp-compat/src/terminal-manager.ts` | `vendor/upstream-desktop-commander/src/terminal-manager.ts` | 552/648 | No |
| `packages/mcp-compat/src/tools/config.ts` | `vendor/upstream-desktop-commander/src/tools/config.ts` | 129/129 | No |
| `packages/mcp-compat/src/tools/edit.ts` | `vendor/upstream-desktop-commander/src/tools/edit.ts` | 0/30 | No |
| `packages/mcp-compat/src/tools/filesystem.ts` | `vendor/upstream-desktop-commander/src/tools/filesystem.ts` | 3/257 | No |
| `packages/mcp-compat/src/tools/improved-process-tools.ts` | `vendor/upstream-desktop-commander/src/tools/improved-process-tools.ts` | 484/551 | No |
| `packages/mcp-compat/src/tools/process.ts` | `vendor/upstream-desktop-commander/src/tools/process.ts` | 3/57 | No |
| `packages/mcp-compat/src/tools/schemas.ts` | `vendor/upstream-desktop-commander/src/tools/schemas.ts` | 240/246 | No |
| `packages/mcp-compat/src/types.ts` | `vendor/upstream-desktop-commander/src/types.ts` | 73/75 | No |

## Behavioral inheritance versus source copying

Donor MCP tool names, schemas, handlers and process/file affordances remain compatibility targets (`docs/audit/COMPONENT-INVENTORY.md`, `docs/audit/REMOVAL-MANIFEST.json`, `docs/audit/CHE-162-STRIP.md`). Intentional differences include fail-closed empty `allowedDirectories`, allowlisted child environments, native-first search, removal of hosted Supabase remote, promotional/onboarding analytics, telemetry, document/UI features and remote file URL fetching. Call-level parity is a product acceptance question, not a code-identity measure. Source copied into an unused compatibility package is still code requiring accurate licensing provenance, even if absent from production execution.

### Other possible sources

`delano/DesktopCommanderMCP-with-privacy` is recorded in `upstream.lock.json` and `THIRD_PARTY.md` as research-only, not vendored; its historical release is not the pinned v0.2.47 baseline. The repository has another explicitly pinned upstream `openai/tunnel-client` as an optional binary, separately licensed Apache-2.0; never count it as Desktop Commander code. A proprietary Remote Desktop Commander service cannot be source-to-source compared based on its public manifests and documentation.

### License and retention

Upstream MIT notice and copyright are preserved under `LICENSES/DesktopCommanderMCP-MIT.txt`, donor `LICENSE`, `THIRD_PARTY.md`, `upstream.lock.json` and package description. Do not remove notices from the donor or the 13 identical and other substantially derived compatibility files. Before publishing an archive or rewriting these files, run provenance checks and check packaged artifact notices separately. No claim is made here that the compiled release includes or omits all legacy compatibility code.

### Prioritized forensic follow-through, distinct from completed proof

1. Extract immutable v0.2.3 and v0.2.4 artifacts, enumerate packaged code and native symbols, confirm `mcp-compat/src`/donor absence or presence and byte hashes; never infer packaging from filenames in source.
2. Instrument one disposable vendor-off canary with call-path traces to show reachable gateway/native code vs dormant compatibility code; no vendor stopping while live workloads are unqualified (CHE-199).
3. Use Git `blame`/diff and AST-aware similarity to classify the 1,702 nonmatching substantive `mcp-compat` lines, then review transformations in all other modules for semantic heritage.
4. Validate SBOM/license distribution and provenance check in CI and exact release artifacts. Keep the baseline pin immutable throughout the comparison.

## Findings that affect an engineering decision

The first-party runtime is **not accurately described** as either `a 100% copy` or `zero borrowed code`: source demonstrably contains a high-copy compatibility shell and a large separately organized execution substrate. Any clean-room or retirement claim must specify whether it refers to architecture, textual code, shipped bytes, active processes, network dependence, or remaining operator workload. This report only proves the exact-text measurements within its stated scope.
