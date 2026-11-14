# Patterns and conventions

Changes should preserve explicit identity, bounded results and fail-closed authorization. The repository conventions are in `AGENTS.md`; code examples below point to implementations rather than prescribing a new style.

## Module boundaries

First-party packages use JavaScript ESM and explicit relative file imports. Public exports usually pass through a package entry point, such as `packages/protocol/src/index.js`. Rust is a two-crate Cargo workspace. Retained TypeScript under `packages/mcp-compat/src/` is compatibility code, not evidence that the whole project is typechecked.

Put universal execution semantics in core, provider lifecycle in providers, protocol framing in adapters and organization behavior in injected extensions. `scripts/check-standalone-boundary.mjs` checks this boundary.

## Errors and results

Use bounded structured results and typed error categories. `packages/files/src/errors.js`, `packages/policy/src/errors.js` and `packages/gateway/src/oauth.mjs` show domain-specific errors. The gateway maps failures to HTTP/JSON-RPC responses; do not leak raw credentials or upstream error bodies.

`packages/execution/src/runtime.js` distinguishes known-not-applied errors from uncertain effects. Preserve that distinction: an exception after a write must not be reported as proof that nothing changed.

## Mutation and authority

- Carry `device_id`; never route by PID.
- Lease request policy instead of mutating shared policy. See `packages/policy/src/policy.js`.
- Supply expected content hashes and workspace fingerprints for concurrent writes.
- Persist recovery receipts before treating an applied mutation as recoverable.
- Build child environments from an allowlist and explicitly granted overlays. See `packages/jobs/src/env.js`.
- Keep secrets and raw output out of audit metadata and semantic evidence statements.

The low-level file engine accepts an optional expected hash. Its existence does not make every caller automatically concurrency-safe.

## Formatting and tests

`.prettierrc` sets two spaces, single quotes, semicolons and a 100-column preference. Native code uses the pinned rustfmt. Tests use `node:test`, `node:assert/strict`, temporary directories and injected providers/clocks/transports.

Review [testing](Development-Testing.md), [security](Security-and-Policy.md) and [workspace transactions](Packages-files.md) before changing effects or policy.
