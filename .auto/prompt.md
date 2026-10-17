# Autoresearch: faster TRANSITIONAL Node content search

## Objective

Cut wall-clock of ChefGroep Commander's in-process Node content search (CHE-165 remainder) on a synthetic but realistic tree: hundreds of text files, allowlist + `realpath` per entry, no `@vscode/ripgrep`, no `rg` spawn, no `cargo`/`rustc` on laptop `joep`.

Production search is owned by native `commanderd` (`crates/commanderd/src/main.rs`, called through `packages/jobs/src/native-search.js`). This harness measures only the transitional JavaScript fallback in `packages/mcp-compat/src/search-manager.ts` and `search-core.js`; its timing does not characterize the native path.

The bench measures the kernel with a production-shaped validator (`packages/files` allowlist + `fs.realpath`). Corpus v2: 40×40 files, 80 lines, literal `CHE_NEEDLE`, `maxResults` 2000 so the tree is fully scanned. It does **not** import `filesystem.ts` (that module loads `isbinaryfile` and writes `~/.claude-server-commander`). Do not point the bench at the live Desktop Commander service.

## Metrics

- **Primary**: `search_ms` (milliseconds, **lower is better**) — median of 9 full content searches after one warmup in a fresh per-invocation corpus.
- **Workload contract**: `hits=200`, `files_visited=1600`, `dirs_visited=41`, `corpus_files=1600`, `corpus_lines=128000`, `corpus_bytes=7259400`, and `inner_runs=9` must remain exact; the evaluator rejects drift.
- **Secondary**: `files_visited`, `dirs_visited`, `p95_ms`, `min_ms`.

## How to Run

`./.auto/measure.sh` — prints `METRIC name=number` lines.

`./.auto/checks.sh` after a passing measure before keep. Failed checks → discard.

`node .auto/evaluate-json.mjs` runs checks then measurement and emits one JSON
object only on success. Child failures, missing, duplicate, non-finite, and empty
measurements produce an error JSON object and nonzero exit status. Every bench
invocation builds and removes its own corpus under `$TMPDIR`; concurrent runs
do not share corpus or check-output paths.

This remains a local legacy harness; it does not configure or migrate any agent
engine. Cursor has no Pi `init_experiment` / `run_experiment` / `log_experiment`
tools. Emulate:

1. `./.auto/measure.sh` (and `./.auto/checks.sh` when the metric improved).
2. Append one JSON line to `.auto/log.jsonl` (gitignored).
3. Improved primary → `git add` in-scope files, `git commit -m "experiment: …"`.
4. Worse/equal/crash/checks_failed → `git restore` in-scope product files; keep `.auto/` (except do not revert log.jsonl).

## Files in Scope

- `packages/mcp-compat/src/search-core.js` — walk + regex matching (primary edit surface).
- `packages/mcp-compat/src/search-manager.ts` — session wrapper; only if the kernel API needs a caller change.
- `tests/files/search-core.test.mjs` — kernel behavior + symlink escape.
- `tests/files/search-remainder.test.mjs` — provenance (no rg / SEARCH_BACKEND).
- `.auto/measure.sh`, `.auto/bench.mjs`, `.auto/checks.sh`, `.auto/prompt.md`, `.auto/ideas.md` — harness only.

## Off Limits

- `vendor/` and live Desktop Commander (`~/.local/bin/desktop-commander`, `~/.claude-server-commander` as a mutation target).
- `crates/**` local `cargo`/`rustc`/`clippy`.
- New npm dependencies, telemetry, public bind, Kater tools, copying plugin cache.
- Weakening `allowedDirectories` fail-closed or following symlinks out of the allowlist.
- Operator `docs/` architecture SSOT; CE overlay; secrets; husky/pre-commit drive-bys.

## Constraints

- `hits` on the bench corpus must not change unless the corpus generator is intentionally versioned (bump `CORPUS_VERSION` and expected_hits together).
- Symlink-to-outside must remain a miss (see `tests/files/search-core.test.mjs`).
- No `rg` / `@vscode/ripgrep`.
- Laptop `/tmp` can be EDQUOT; corpus and mkdtemp use `$HOME/tmp` (`TMPDIR`).
- Tests: `search-core`, `search-remainder`, golden `files-search` must pass on keep.

## Workload notes (baseline shape)

The kernel currently:

1. Sequential `readdir` + await `validatePath` (allowlist + realpath) **per directory entry**.
2. Canonicalizes each entered directory and visits each identity once, preventing alias/cycle duplication.
3. Uses a forward `indexOf` scan for literal hits; regex mode still splits lines and preserves line anchors.
4. Rechecks cancellation, result limit, and deadline between entries and after file reads.
5. Skips `node_modules` and `.git` by name; skips hidden unless `includeHidden`.
6. Caps at `maxResults` (bench uses 2000 so corpus v2 is fully scanned).

Hottest likely costs: per-entry `realpath`, per-file regex compile, full-file line split, fully serial awaits.

## What's Been Tried

- Setup: extracted walk into `search-core.js` so measurement does not load MCP filesystem/config.
- Setup: reject resolved paths that escape the search root (`isUnderRoot`). Donor-style allowlist-on-unresolved-path followed a symlink to an outside file (bench saw 81 hits / expected 80). This is a security invariant, not a perf experiment. Production `filesystem.ts` `validatePath` still allowlists the unresolved path; kernel containment is the search-layer backstop.
- Discard: hoist `buildContentRegex` alone. Wall time moved with machine noise (124 vs 206); regex compile is not the bottleneck vs `realpath`+`readFile`.
- Harness: warmup 1 + median of 9. First 5-run baseline (~124ms) was a quiet-machine outlier; same HEAD walk on this harness sits ~187–199ms.
- Superseded for security: skipping `validatePath`/`realpath` for non-symlink dirents improved the synthetic benchmark but weakened allowlist enforcement. The current kernel validates every descent/read and keeps only the cheap contained-parent join check.
- Discard: `READ_CONCURRENCY=8` file pool. 283–297ms and p95 350–500 on this small-file SSD corpus. Do not retry pooling here.
- Keep: `literalSearch` `includes()` prefilter before `split`. Paired A/B vs skip-realpath tip: 207–224ms → 132–174ms. Regex (non-literal) path unchanged so `^`/`$` stay line-anchored.
- Keep: literal line indexer (`indexOf` + newline count) instead of `split` on hit files. One result per matching line. Checks pass. Median ~93–114ms vs ~132ms includes-keep.
- Harden: canonical-directory deduplication prevents in-root aliases and ancestor symlink cycles from multiplying traversal; deadline checks now apply throughout the walk.

## Loop policy

Primary metric is king. Improved → keep. Worse or equal → discard. Simpler for equal perf → keep. Do not thrash the same idea. Never ask to continue.
