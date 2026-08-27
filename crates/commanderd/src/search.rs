//! Embedded ignore-aware recursive regex search — transitional implementation seam.
//!
//! CHE-201 makes `commanderd` compile/test as a real crate. Search itself remains
//! TRANSITIONAL Node in mcp-compat until native parity lands
//! (`packages/mcp-compat/src/search-manager.ts`). No `@vscode/ripgrep`, no `rg`
//! binary. Do not delete the JS fallback pretending this module is green.
//! Do not cargo build on laptop `joep`; native Rust gates run on the designated runner.

#![allow(dead_code)]

/// Placeholder for the future native search engine.
pub struct NativeSearchEngine;

impl NativeSearchEngine {
    pub fn not_built_on_joep() -> &'static str {
        "TRANSITIONAL Node search remains until CI/platform builds commanderd"
    }
}
