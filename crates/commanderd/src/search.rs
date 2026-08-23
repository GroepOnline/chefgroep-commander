//! Embedded ignore-aware recursive regex search — source stub.
//!
//! CHE-165 remainder: do not cargo build on laptop `joep`. Until platform/CI
//! builds commanderd, mcp-compat keeps TRANSITIONAL Node recursive regex search
//! (`packages/mcp-compat/src/search-manager.ts`). No `@vscode/ripgrep`, no `rg`
//! binary. Do not delete the JS fallback pretending this module is green.

#![allow(dead_code)]

/// Placeholder for the future native search engine.
pub struct NativeSearchEngine;

impl NativeSearchEngine {
    pub fn not_built_on_joep() -> &'static str {
        "TRANSITIONAL Node search remains until CI/platform builds commanderd"
    }
}
