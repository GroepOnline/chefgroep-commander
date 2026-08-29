# CHE-213 native embedded search evidence

Issue: [CHE-213](https://linear.app/chefgroepp/issue/CHE-213/commander-m41c-native-embedded-search-ownership-and-parity)

## Ownership

- `crates/commanderd/src/search.rs` implements embedded recursive file/content search.
- `commanderd search-json` accepts one already-authorized canonical root over stdin and returns bounded structured JSON.
- `packages/mcp-compat/src/search-manager.ts` remains the public compatibility facade. It calls `validatePath(rootPath)` before native delegation.
- `COMMANDER_COMMANDERD_BIN` selects native search. A configured native backend fails closed on native errors; it does not silently fall back to Node.
- Without native Commander configured, the existing in-process Node walker remains an explicit compatibility fallback.
- No external `rg`, `@vscode/ripgrep`, donor Desktop Commander or vendor remote is introduced.

## Contract

Native search preserves the supported Commander search shape: file/content modes, case control, literal/regex content matching, explicit rejection of invalid or non-portable regex syntax, `filePattern`, hidden-file control, exact-name early termination, deterministic traversal, 200-character content match windows, timeout and bounded `maxResults`. `.git` and `node_modules` are skipped and symlink directories are not followed. Empty patterns fail closed on native and Node fallback with an explicit invalid-input error. Both backends probe one result beyond `maxResults`, so `truncated` is only true when an additional match is observed. The Node fallback sorts dirents by name and returns `truncated`/`timedOut`.

`maxResults` is a positive finite integer at the MCP schema boundary. The shared manager/bridge normalizer defaults omitted values to 500, truncates fractions, clamps values below one to one, clamps oversized values to the exact JSON-safe range, and rejects non-finite values. The normalized integer is sent to both native and fallback backends, so their probe and truncation behavior cannot diverge.

Portable regex is deliberately the intersection of JavaScript and Rust `regex`, compiled without Unicode mode or engine-specific flags. Look-around, backreferences, named groups, inline flags/comments, Unicode property escapes (`\p`/`\P`), POSIX classes and dialect-only escapes such as `\R`, `\K`, `\Q`, `\E` and `\N` are rejected before either backend runs. `literalSearch` remains the explicit escape hatch for exact text.

## Evidence

Build host: `chef-platform-aws-01`.

- `cargo fmt --all -- --check`: green.
- `cargo test --workspace`: 13/13 native tests green after adding three search tests.
- release binary SHA-256 at this slice: `666fc136a766dd87c90af4e17e380ec5a8e71260e8edf1b59e744602a3c45e9a`.
- real release-binary fixture search for `needle`: exactly 3 matches, in deterministic order: `README.md:1`, `README.md:2`, `src/app.rs:1`.
- fixture also contained matching `.git/config` and `node_modules/pkg/skip.js`; neither appeared in results.
- native bridge regression proves the child environment does not inherit an unrelated parent secret.

Additional parity/performance evidence:

- compatibility Node fallback on the same normalized fixture returned the same three relative paths, lines, match text and order as native search;
- the real Node `searchWithCommanderd` bridge against the release binary returned the same three native results, proving the actual JS→Rust seam;
- representative repo-tree content search (`*.rs`, `NativeSearchEngine`, max 50, timeout 5s) returned 6 matches in 3 ms on `chef-platform-aws-01`, without truncation or timeout.

Final exact-head full-repo evidence is recorded on the CHE-213 PR before it leaves draft.
