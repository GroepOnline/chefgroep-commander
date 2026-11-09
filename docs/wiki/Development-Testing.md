# Testing

Node tests exercise protocol, effects, transport and deployment contracts. Rust tests cover the native runtime. Neither a source-only smoke test nor a successful health HTTP response replaces exact-artifact acceptance.

## Commands

| Scope | Command |
| --- | --- |
| Focused Node file | `node --test --test-reporter spec tests/files/engine.test.mjs` |
| Capability-checked local run | `npm run verify:local -- tests/files/engine.test.mjs` |
| Root Node gate | `COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test` |
| Syntax checks | `npm run lint` |
| Native runner only | `cargo test --workspace --locked` |
| Native style/lint | `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets --locked -- -D warnings` |

`package.json` enumerates test directories and then runs convergence checks. The glob now covers `tests/screen/*.test.mjs` plus the newer `tests/graph`, `tests/browser`, `tests/ci`, `tests/release` and `tests/skills` trees; `npm run test:skills` and `npm run test:screen` remain usable as focused lanes. The root typecheck script prints a source-status message and is not a comprehensive static typechecker.

## Patterns

`tests/files/engine.test.mjs` uses temporary fixtures, asserts snapshots and unchanged bytes after rejection, and covers stale hashes and dry runs. `tests/gateway/streamable-http.test.mjs` uses a fake native supervisor and temporary loopback HTTP endpoints. That fake proves adapter behavior, not native process correctness.

`tests/egress/interceptor.test.mjs` allows loopback but rejects unexpected public destinations, including telemetry collectors. Tests should inject SDK transports, provider clients, clocks and binaries rather than use real accounts.

## Required negative cases

Cover wrong-device affinity, missing grants, outside-root paths, retry conflicts, cancelled child groups, stale workspace state, corrupt ledgers and audit tampering. Search backend failures should remain fail-closed; timeout regressions are not waived as machine-speed noise.

The egress suite restores `docs/audit/egress-scan.json`; never stage all updates blindly after running it. Check `.github/workflows/ci.yml` for the actual required lane and repeat exact-head validation after changes.

See [debugging](Development-Debugging.md) and [by the numbers](By-the-Numbers.md) for test-count limits.
