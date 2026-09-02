---
title: Node test suite needs an FTS5 Node, not /exec-daemon/node
date: 2026-08-30
last_updated: 2026-09-02
category: environment
module: dev-environment
problem_type: environment_trap
component: tooling
severity: high
applies_when:
  - running the Node test suite in a Cloud Agent (npm test / node --test)
  - tests/audit or tests/protocol fail with "no such module: fts5"
  - committing while the husky pre-commit runs the full suite
  - setting up or verifying the Cloud Agent environment
  - a SearchManager timeout test fails on a fast VM
tags:
  - dev-environment
  - node-sqlite
  - fts5
  - audit-store
  - exec-daemon-node
  - cloud-agent
  - search-manager
---

# Node test suite needs an FTS5 Node, not /exec-daemon/node

## Context

The audit store opens SQLite through the built-in `node:sqlite` `DatabaseSync` and runs a schema that declares an FTS5 virtual table over redacted summaries: `CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(...)` (`packages/audit/src/schema.sql:50`), executed at `this.db.exec(SCHEMA_SQL)` (`packages/audit/src/store.js:117`). If the running Node's bundled SQLite was built **without** FTS5, that `exec` throws `ERR_SQLITE_ERROR: no such module: fts5` at construction time.

In a Cloud Agent the ambient `node` is not necessarily the project Node. Two builds coexist on the VM:

- `/exec-daemon/node` — a Cursor-internal build whose bundled SQLite has **FTS5 absent**. It is on `PATH` via `/exec-daemon`, which the agent Shell wrapper can place ahead of everything.
- an official nvm-managed Node 22 build — satisfies `engines.node` (`>=22.22.1`) and **FTS5 present**.

When `node` resolves to `/exec-daemon/node`, `npm test` fails closed in every suite that constructs an `AuditStore`. That is not an audit-store defect. CI never sees the trap as a missing feature: the `node-compat` job probes FTS5 on Node `22.22.1` (`.github/workflows/ci.yml:110-116`, `tests/ci/merge-gate.test.mjs:74-77`) and other Node jobs use official `actions/setup-node` pins. The trap is Cloud-Agent PATH order, which is why it is easy to mis-diagnose as a code defect.

The durable Cloud fix landed in GroepOnline/chefgroep-commander#43 (not #35: that draft was closed unmerged). `scripts/cloud-agent-install.sh` shims an FTS5 Node ahead of `/exec-daemon`, and `npm run doctor:cloud-agent` fails the Build if either the default PATH or the sanitized `packages/targets` PATH lacks FTS5 (`tests/ci/cloud-agent-environment.test.mjs:28-32`).

## Guidance

Do not edit `packages/audit` to drop FTS5. Force an FTS5 Node; prefer the repo-managed install over an ad-hoc `PATH` export.

### 1. Verify FTS5 before blaming the store

```bash
node -e 'new (require("node:sqlite").DatabaseSync)(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)")' \
  && echo "FTS5 OK" || echo "FTS5 MISSING — wrong node"
```

`FTS5 MISSING` means `node` is `/exec-daemon/node` (confirm with `which node; node --version`). The store correctly requires FTS5.

### 2. Repair Cloud PATH with the install + doctor, not `--no-verify`

On a Cloud Agent, rerun `bash scripts/cloud-agent-install.sh` then `npm run doctor:cloud-agent`. The install mirrors an FTS5 Node 22 build into a directory that precedes `/exec-daemon` (`scripts/cloud-agent-install.sh:16-30`) and fail-closes if the sanitized helper PATH still lacks FTS5. `docs/CLOUD_AGENT.md` and `AGENTS.md` (`## Cursor Cloud specific instructions`) are the operator SSOT.

If a shell still resolves `/exec-daemon/node` (snapshot without the shim), prepend the nvm bin explicitly as recovery — then rerun the install so the next snapshot is not broken:

```bash
export PATH="$(dirname "$(nvm which 22 2>/dev/null || echo /home/ubuntu/.nvm/versions/node/v22.22.2/bin/node)"):$PATH"
```

Then `COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test`.

### 3. Do not waive the SearchManager timeout test

`SearchManager timeout kills a catastrophic regexp worker` (`tests/files/search-manager-runtime.test.mjs:51-70`) uses a 24-`a` corpus and `timeout: 20` so the parent deadline wins on a fast Cloud VM. `AGENTS.md` says not to waive that test as machine-speed noise. A failure there is a real timeout-contract regression, not an FTS5 symptom.

### 4. Committing: husky runs the whole suite; never `--no-verify`

`.husky/pre-commit` runs `npx lint-staged`, unsets hook-local `GIT_*`, then `npm run typecheck` and `npm run test`. A non-login Cloud shell that still hits `/exec-daemon/node` will fail FTS5 in the hook. Fix Node via the install/shim, then commit with hooks on. Do not weaken the hook, do not drop the FTS5 schema, and do not `--no-verify`. After the suite rewrites tracked `docs/audit/egress-scan.json`, restore that file to HEAD; do not commit the generated timestamp.

## Why This Matters

`no such module: fts5` reads like a broken audit store, so the tempting "fixes" are all wrong and destructive: dropping the FTS5 virtual table, swapping `node:sqlite` for a shimmed driver, or marking the audit/protocol suites as skips. Each would hide a real capability the store depends on (redaction-scoped full-text search, `SECURITY.md` invariants) and would still be green on CI while lying locally. The actual defect is Node selection on the VM. Equally, treating the SearchManager timeout as flake after #43 made it deterministic invites someone to weaken a contract that CI and Cloud now both require.

## When to Apply

- Any Cloud Agent run of `npm test` / `node --test` on this repo, before trusting a red result.
- `tests/audit/*` or `tests/protocol/*` fail with `ERR_SQLITE_ERROR` / `no such module: fts5`.
- Setting up or verifying the Cloud Agent environment (`scripts/cloud-agent-install.sh`, `npm run doctor:cloud-agent`).
- A commit is blocked by husky on a docs/env-only change — repair Node or restore generated audit JSON; do not skip hooks.
- Someone reports the `SearchManager timeout` test as newly failing — treat it as a timeout-contract failure, not FTS5.

## Examples

### Wrong

```bash
npm test
# no such module: fts5 in tests/audit + tests/protocol
# → agent edits packages/audit/src/schema.sql to drop events_fts, or commits --no-verify
```

### Right

```bash
which node                       # /exec-daemon/node  → wrong
bash scripts/cloud-agent-install.sh
npm run doctor:cloud-agent
which node && node --version     # FTS5 Node 22.22.x
COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test
```

## Related

- `packages/audit/src/store.js:117` — `this.db.exec(SCHEMA_SQL)`; throws `no such module: fts5` on an FTS5-less Node
- `packages/audit/src/schema.sql:50` — `CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(...)`
- `scripts/cloud-agent-install.sh` — shims FTS5 Node ahead of `/exec-daemon`
- `tests/ci/cloud-agent-environment.test.mjs` — fail-closed sanitized-PATH FTS5
- `.github/workflows/ci.yml` — `node-compat` FTS5 probe on Node `22.22.1`
- `tests/files/search-manager-runtime.test.mjs:51-70` — deterministic SearchManager timeout
- `.husky/pre-commit` — unsets `GIT_*`, then typecheck and the full `npm test`
- `AGENTS.md` — `## Cursor Cloud specific instructions`
- `docs/CLOUD_AGENT.md` — lifecycle, FTS5 invariants, doctor
- GroepOnline/chefgroep-commander#43 — merged 2026-09-01; durable Cloud FTS5 shim + doctor
- GroepOnline/chefgroep-commander#35 — closed unmerged; do not cite as the land
