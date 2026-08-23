# ADR-0004: No external ripgrep executable in the end architecture

Status: Accepted
Date: 2026-08-23
Issue: CHE-161 / CHE-162 / CHE-165

## Context

Desktop Commander depends on `@vscode/ripgrep`, which downloads a platform `rg` binary (`postinstall` → `verify-ripgrep.js`). That is an extra executable, an install-time network path, and a supply-chain surface. A naive Node `fs` walker is too slow to be the final search engine.

## Decision

- Final search lives in Rust `commanderd` using embedded native crates/primitives (recursive, ignore-aware regex). No `rg` binary shipped or downloaded.
- CHE-162 may keep a **transitional** in-process Node fallback: recursive, regex, path root, glob/extensions, basic ignore, limits, cancellation, bounded output. No fuzzy, no external binary. Marked transitional in code and docs.
- Fuzzy search / promotional log analysis from the donor is not a Commander core feature.

## Consequences

- CHE-162 removes `@vscode/ripgrep` and `verify-ripgrep.js` from runtime.
- Golden tests capture donor search *behavior* (recursive regex, allowed-dir filtering) as compatibility intent, not the `rg` implementation.
