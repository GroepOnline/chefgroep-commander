---
title: Node test suite needs an FTS5 Node, not /exec-daemon/node
date: 2026-08-30
last_updated: 2026-08-30
category: environment
module: dev-environment
problem_type: environment_trap
component: audit_store
severity: high
applies_when:
  - running the Node test suite in a Cloud Agent (npm test / node --test)
  - tests/audit or tests/protocol fail with "no such module: fts5"
  - committing while the husky pre-commit runs the full suite
  - setting up or verifying the Cloud Agent environment
  - a single SearchManager timeout test fails on a fast VM
tags:
  - dev-environment
  - node-sqlite
  - fts5
  - audit-store
  - exec-daemon-node
  - nvm
  - cloud-agent
  - flaky-test
  - search-manager
---

# Node test suite needs an FTS5 Node, not /exec-daemon/node

## Context

The audit store opens SQLite through the built-in `node:sqlite` `DatabaseSync` and runs a schema that declares an FTS5 virtual table over redacted summaries: `CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(...)` (`packages/audit/src/schema.sql:50`), executed at `this.db.exec(SCHEMA_SQL)` (`packages/audit/src/store.js:78`). If the running Node's bundled SQLite was built **without** FTS5, that `exec` throws `ERR_SQLITE_ERROR: no such module: fts5` at construction time.

In a Cloud Agent the ambient `node` is not necessarily the project Node. Two builds coexist on the VM:

- `/exec-daemon/node` — a Cursor-internal build, `v22.14.0`, SQLite `3.47.2`, **FTS5 absent**. It is on `PATH` via `/exec-daemon`, which the agent Shell wrapper can place ahead of everything.
- `~/.nvm/versions/node/v22.22.x/bin/node` — the project Node (satisfies `engines.node` and `lint-staged`), SQLite `3.51.2`, **FTS5 present**.

When `node` resolves to `/exec-daemon/node`, `npm test` fails closed in every suite that constructs an `AuditStore`: on 2026-08-30 that was ~11 `no such module: fts5` errors across `tests/audit/*` ("FTS5 matches redacted summaries..."), `tests/protocol/mcp-adapter.test.mjs` (`write_file`, `start_process`), and the file-search runtime tests (`package.json` test script, line 11, enumerates these dirs). With the project Node the same suite is `308/309`.

CI never sees this because `.github/workflows/ci.yml` uses `actions/setup-node@v4` with `node-version: '22'` (`.github/workflows/ci.yml:22-25`) — the official Node.js distribution bundles an FTS5-enabled SQLite. The trap is Cloud-Agent-only, which is exactly why it is easy to mis-diagnose as a code defect.

This is verified: reproduced on the setup VM, root-caused to Node's bundled SQLite, and fixed by documenting the requirement in `AGENTS.md` under `## Cursor Cloud specific instructions` (PR GroepOnline/chefgroep-commander#35). Environment build `bld-20260830-b6cbc218-...` and a fresh Cloud Agent booted from it both confirmed `FTS5 OK` and `308/309` once the project Node was used.

## Guidance

Force the project Node before running the Node suite; never trust the ambient `node`.

### 1. Verify FTS5 before running tests

```bash
node -e 'new (require("node:sqlite").DatabaseSync)(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)")' \
  && echo "FTS5 OK" || echo "FTS5 MISSING — wrong node"
```

`FTS5 MISSING` means `node` is `/exec-daemon/node` (confirm with `which node; node --version`). Do not "fix" it by editing `packages/audit` — the store correctly requires FTS5.

### 2. Put the project (nvm) Node ahead of /exec-daemon

`PATH` resolution is **not deterministic across VMs/shells**. On one VM a login shell (`bash -lc`) resolved `node` to nvm; on a fresh agent `/exec-daemon` still won even under `bash -lc` and `nvm use` did not reorder the pre-existing entry. So prepend the nvm bin explicitly rather than assuming a login shell fixes it:

```bash
export PATH="$(dirname "$(nvm which 22 2>/dev/null || echo /home/ubuntu/.nvm/versions/node/v22.22.2/bin/node)"):$PATH"
```

Then `COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test`.

### 3. Treat the one SearchManager timeout failure as timing noise, not FTS5

Orthogonal, machine-speed-dependent flake: `SearchManager timeout kills a catastrophic regexp worker` (`tests/files/search-manager-runtime.test.mjs:51-71`). It runs `(a+)+$` against 20 `a`s + `X` with a `timeout: 100` (ms) and asserts `isError === true`. The catastrophic regex is ~63 ms raw on a fast idle VM, so worker startup + match can finish **under** 100 ms → `isError === false` → the assert fails. On the slower self-hosted CI runner the same 100 ms budget is exceeded, the worker is terminated, and it passes. This fails regardless of which Node runs; do not conflate it with the FTS5 failures. Expected clean result on a fast VM is therefore `309 tests, 308 pass, 1 fail`, that one being this test. CI at the exact head is authoritative.

### 4. Committing: the husky pre-commit runs the whole suite

`.husky/pre-commit` runs `npx lint-staged`, `npm run typecheck`, then `npm run test`. It executes in a non-login shell, so it hits `/exec-daemon/node` (FTS5 failures) **and** the SearchManager timing test — neither of which a docs/env-only change touches. Either prepend the nvm bin for the hook or commit env/docs-only changes with `--no-verify`, and say so in the commit message. Do not weaken the hook or delete the FTS5 schema to make it pass.

## Why This Matters

`no such module: fts5` reads like a broken audit store, so the tempting "fixes" are all wrong and destructive: dropping the FTS5 virtual table, swapping `node:sqlite` for a shimmed driver, or marking the audit/protocol suites as skips. Each would hide a real capability the store depends on (redaction-scoped full-text search, `SECURITY.md` invariants) and would still be green on CI while lying locally. The actual defect is Node selection on the VM, and the fix costs nothing at runtime: point `node` at the FTS5 build. Equally, letting the SearchManager timing flake get lumped in with the FTS5 errors invites someone to "stabilize" a test that is already correct on the authoritative runner.

## When to Apply

- Any Cloud Agent run of `npm test` / `node --test` on this repo, before trusting a red result.
- `tests/audit/*` or `tests/protocol/*` fail with `ERR_SQLITE_ERROR` / `no such module: fts5`.
- Setting up or verifying the Cloud Agent environment (`install = npm ci` + `cargo fetch --locked`; base image ships nvm Node `22.22.x` + Rust `1.83`).
- A commit is blocked by the husky pre-commit on a docs/env-only change.
- Someone reports the `SearchManager timeout` test as newly failing — check the VM speed and the runner before touching the test.

## Examples

### Wrong

```bash
npm test
# no such module: fts5 in tests/audit + tests/protocol
# → agent edits packages/audit/src/schema.sql to drop events_fts, or skips the suites
```

### Right

```bash
which node                       # /exec-daemon/node  → wrong
node -e 'new (require("node:sqlite").DatabaseSync)(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)")' \
  && echo ok || echo missing     # missing → confirmed
export PATH="/home/ubuntu/.nvm/versions/node/v22.22.2/bin:$PATH"
which node && node --version     # nvm v22.22.x
COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test
# 309 tests, 308 pass, 1 fail (SearchManager timeout — timing race, green on CI)
```

## Related

- `packages/audit/src/store.js:78` — `this.db.exec(SCHEMA_SQL)`; throws `no such module: fts5` on an FTS5-less Node
- `packages/audit/src/schema.sql:50` — `CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(...)`
- `.github/workflows/ci.yml:22-25` — CI uses official `actions/setup-node@v4` node 22 (FTS5 present); the authoritative runner
- `tests/files/search-manager-runtime.test.mjs:51-71` — machine-speed `SearchManager timeout` flake (independent of FTS5)
- `.husky/pre-commit` — runs `lint-staged`, `typecheck`, and the full `npm test`
- `AGENTS.md` — `## Cursor Cloud specific instructions` (toolchain, FTS5 gotcha, canonical gates)
- GroepOnline/chefgroep-commander#35 — env-setup docs PR that records this guidance
