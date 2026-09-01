---
title: Revive stale Node packages to current Commander contracts - Plan
type: feat
date: 2026-08-31
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
module: commander-runtime
problem_type: contract-alignment
tags: [mcp-compat, files, jobs, audit, protocol, gateway]
---

# Revive stale Node packages to current Commander contracts - Plan

## Goal Capsule

- **Objective:** Align `packages/mcp-compat`, `packages/files`, `packages/jobs`, `packages/audit`, and JS `packages/protocol` with the live Commander contracts so agents get the same envelopes on HTTP and on the compat facade.
- **Authority:** `STRATEGY.md`, `CONCEPTS.md`, `docs/adr/ADR-0001-protocol-daemon-gateway-mcp-facade.md`, `docs/adr/ADR-0002-stateless-gateway-device-local-state.md`, `docs/adr/ADR-0003-capability-security-not-regex.md`, `docs/protocol/v1.md`, `docs/audit/CHE-163-PROTOCOL.md` through `CHE-166-POLICY.md`, `docs/audit/CHE-203-NATIVE-PROCESS.md`, `docs/audit/CHE-213-NATIVE-SEARCH.md`.
- **Execution profile:** Contract alignment of existing Node seams. Characterization before donor-shaped mcp-compat edits. No vendor-off. No control-contract v2.
- **Stop conditions:** Stop if the work would add a production MCP tool, grow `packages/mcp-compat/src/server.ts`, treat Node as the daemon SSOT, reintroduce CHE-162 egress, or implement ADR-0009 fields.
- **Tail ownership:** Compact `machine.search`, MCP wait-enum exposure, `commanderd` calling Node `AuditStore`, and control-contract v2 stay on their own plans.

---

## Product Contract

### Summary

Last-commit dates from 23–24 Aug marked these packages as untouched. `packages/jobs` and `packages/protocol` already sit on the gateway hot path. The remaining gap is dual semantics: PID-keyed maps, terminal-text parsing, minted job ids, `:memory:` audit, and `audit_id: null` on production `machine.run`.

This plan revives those packages in place so they speak protocol + `commanderd` + gateway. It does not delete them and does not wait for control-contract v2.

Product Contract preservation: bootstrap. No upstream requirements-only artifact.

### Problem Frame

Agents already call three gateway tools and receive `structuredContent` `RunResult`. Production HTTP still returns `audit_id: null`. Compat still wraps donor handlers, mints a second `job_id`, and parses pid and status from terminal text. HTTP and the test facade therefore disagree on address and evidence.

STRATEGY still needs a first-party substrate with MCP as a facade. Frozen donor glue on the Node side keeps that substrate looking merged while the facade still scrapes terminals.

### Key Decisions

- Revive the named packages in place rather than delete or quarantine them. (session-settled: user-directed — chosen over cut/quarantine and audit-only: last-touch inventory should become live contract alignment, not deletion.) Governs R1, R2, R5, R6, R9, R13.
- Production agents keep the three-tool HTTP catalog. Donor names stay test/compat only. Governs R1, R2.
- `RunResult` carries address (`device_id` / `session_id` / `job_id`) plus `audit_id`. `ScreenshotResult` stays `device_id` plus blob/file refs. Governs R6, R7.

### Requirements

**Catalog and facade**

- R1. Production HTTP `tools/list` remains exactly `machine.run`, `machine.task`, `machine.screenshot`.
- R2. Donor tool names may exist in `packages/mcp-compat` for compatibility tests. `packages/mcp-compat/src/server.ts` does not gain tools.
- R3. Agent-visible success and failure from revived paths are protocol envelopes in `structuredContent`. Callers do not recover status, pid, or `job_id` from terminal text.

**Identity**

- R4. Production HTTP fails closed without `device_id`. PID is a local attribute and never a route key.
- R5. A compat process envelope uses the `job_id` the supervisor adopted. It does not mint a second `job_id`.
- R13. Non-test mcp-compat fails closed without `COMMANDER_DEVICE_ID` or an injected device identity. It does not mint `device_id`. The check runs before spawn or file mutation.

**Results and evidence**

- R6. `machine.run` success and failure return a `RunResult` whose `audit_id` is non-null when `persistDir` is set.
- R7. `ScreenshotResult` keeps `device_id` plus blob/file refs. This work does not add `session_id`, `job_id`, or `audit_id` to that type.

**Engines**

- R8. Compat file mutations go through `FileEngine`. Empty `allowedDirectories` stays fail-closed.
- R9. Agent-visible audit is hash-chained SQLite at `$persistDir/audit.sqlite`. `COMMANDER_AUDIT_PATH` may override only to a filesystem path that is not `:memory:` and that stays under the isolated persistDir rules. `:memory:` is allowed only in isolated tests.
- R10. When `COMMANDER_COMMANDERD_BIN` and persistDir configure native Commander, native owns process and search. Node is the fallback. Native orphan cleanup does not kill Node jobs.

**Security**

- R11. Authorization is identity plus capabilities plus isolation. `blockedCommands` remains UX only.
- R12. CHE-162 stays green: no telemetry, vendor remote, URL file reads, or ripgrep.

### Actors

- A1. Agent clients (Cursor, Codex, ChatGPT, Kater).
- A2. `commander-gateway`.
- A3. `commanderd`.
- A4. mcp-compat stdio/test facade.

### Key Flows

- F1. HTTP `machine.run` on the Node fallback
  - **Trigger:** A1 calls `machine.run` with `device_id`.
  - **Actors:** A1, A2.
  - **Steps:** Address gate. Policy. `JobSupervisor.run`. Audit append. `structuredContent` is `RunResult`.
  - **Outcome:** Envelope address matches the supervisor job. `audit_id` is non-null when persistDir is set.
  - **Covered by:** R3, R4, R6, R11.
- F2. HTTP `machine.run` on native commanderd
  - **Trigger:** Same call with native bin plus persistDir configured.
  - **Actors:** A1, A2, A3.
  - **Steps:** Node prepares address/session. Native owns the child. `runResultFromNative` fills `RunResult` including `audit_id`. Job rows are not dual-written to Node `runtime.json`.
  - **Outcome:** Envelope fields match Node fallback on address, status, cursors, and `audit_id` presence. PID may differ.
  - **Covered by:** R6, R10.
- F3. Compat `start_process` wrap
  - **Trigger:** A4 donor tool in tests or local adapter.
  - **Actors:** A4.
  - **Steps:** Fail closed without device identity. `terminal-manager` adopts into the supervisor. Wrapper takes structured pid, `job_id`, and status. Audit append on the device-path store.
  - **Outcome:** Envelope address equals the adopted handle. Status, pid, and `job_id` are not taken from terminal text.
  - **Covered by:** R3, R5, R9, R13.
- F4. Compat file mutation
  - **Trigger:** A4 donor write or edit in tests.
  - **Actors:** A4.
  - **Steps:** Fail closed without device identity. `FileEngine` mutates. Wrap returns `snapshot_id` and durable `audit_id` when persistDir is set.
  - **Outcome:** Empty allowlist denies. Success is a protocol envelope.
  - **Covered by:** R3, R8, R9, R13.

### Acceptance Examples

- AE1. Covers R1.
  - **Given:** A gateway HTTP session.
  - **When:** The client lists tools.
  - **Then:** The list is exactly `machine.run`, `machine.task`, `machine.screenshot`.
- AE2. Covers R3, R5.
  - **Given:** Compat `start_process` has adopted a supervisor job.
  - **When:** `wrapStartProcess` builds the MCP result.
  - **Then:** `structuredContent.job_id` equals the adopted `job_id`. Pid and status are not taken from terminal text.
- AE3. Covers R4.
  - **Given:** HTTP `machine.run` with no `device_id`.
  - **When:** The call is dispatched.
  - **Then:** The gateway fails closed with `MISSING_DEVICE_ID` or equivalent. It does not invent a device.
- AE4. Covers R6, R9.
  - **Given:** Gateway `machine.run` with persistDir set.
  - **When:** The command exits.
  - **Then:** `structuredContent.audit_id` is a stored chain id, and the SQLite file is under persistDir (or `COMMANDER_AUDIT_PATH`).
- AE5. Covers R7.
  - **Given:** A screenshot capture.
  - **When:** `createScreenshotResult` is decoded.
  - **Then:** Required keys stay the current screenshot set. No new session/job/audit fields.
- AE6. Covers R10.
  - **Given:** Native bin plus persistDir, plus a Node-owned job in the ledger.
  - **When:** Native orphan reconcile runs.
  - **Then:** The Node job remains. Only `runtime_owner=commanderd` rows are eligible.
- AE7. Covers R13.
  - **Given:** Non-test mcp-compat with unset `COMMANDER_DEVICE_ID` and no injected identity.
  - **When:** `start_process` or a file mutation is requested.
  - **Then:** The call fails closed before spawn or write. No minted `dev_…` address and no durable `audit_id` on a random device.

### Success Criteria

- HTTP `machine.run` returns decodeable `RunResult` with non-null `audit_id` when persistDir is set.
- Compat process wrap no longer recovers status, pid, or `job_id` from terminal text and no longer mints a disconnected `job_id`.
- `npm run test:protocol`, `test:jobs`, `test:files`, `test:audit`, `test:gateway`, `test:egress`, and `test:golden` stay green.
- `tools/list` remains three names.

### Scope Boundaries

**In scope**

- The five named packages plus the gateway result path required for R6 (`machine.run` only).
- Supervisor share semantics when gateway and mcp-compat are co-hosted or share persistDir.

**Deferred for later**

- Compact `machine.search` on HTTP.
- `packages/tasks` and `machine.task` result envelopes. R1 still freezes the three-name catalog. R6 does not require `audit_id` on `machine.task`.
- Exposing jobs wait modes (`idle` / `regex` / `timeout`) on the MCP schema.
- `commanderd` calling Node `AuditStore` as its chain (M4 files/audit stay Node per CHE-165).
- Control-contract v2 / ADR-0009 (`request_id`, leases, retry). See `.compound-engineering/artifacts/plans/2026-08-31-003-feat-rdc-control-contract-cutover-plan.md`.

**Outside this product's identity**

- Auto-merging vendor Desktop Commander.
- Vendor-off canary or fleet cutover.
- Growing Kater native tool counts.
- Treating `blockedCommands` as a sandbox.

**Deferred to Follow-Up Work**

- Delete unused `packages/gateway/src/exec.mjs`.
- Replace source-shape locks in `tests/jobs/mcp-seam.test.mjs` beyond what U3 needs.
- Capture a solutions entry for “Node revive vs native ownership” after this lands.

### Dependencies

- Landed native process/search ownership (CHE-203 / CHE-213) remains the SSOT when native is configured.
- Policy package is not rewritten. Revive callers keep using `packages/policy`.

---

## Planning Contract

### Key Technical Decisions

- KTD1. Treat last-commit age as residual dual-semantics, not unused trees. `packages/jobs` and `packages/protocol` already serve gateway. Revive finishes identity, audit, and mcp-compat glue. Rationale: import/call graph shows live consumers. Cutting would drop first-party seams.
- KTD2. Keep the production catalog at three primitives. File read/edit, search, and audit query stay engines behind those primitives and behind the test facade. Rationale: ADR-0001 plus agent-parity. A live donor zoo splits ChatGPT/Kater from Cursor/Codex.
- KTD3. Gateway owns the in-process `JobSupervisor` it constructs. mcp-compat accepts an injected supervisor when co-hosted. When co-hosted, inject the same `AuditStore` instance. Separate processes share persistDir only and do not promise live cross-process cancel.
- KTD4. Delete `pidFromMcpResult` text matching and the stdout status match (`Process (exited|finished)` / checkmark). Pid, `job_id`, and status come from `adopt` / `CommandExecutionResult`. Fail closed if structured pid/`job_id` is missing.
- KTD5. Audit file SSOT is `$persistDir/audit.sqlite`. Standalone mcp-compat persistDir is `COMMANDER_JOBS_DIR`. `COMMANDER_AUDIT_PATH` may override only to a non-memory isolated filesystem path. Thread an optional `AuditStore` into `JobSupervisor._result` and `runResultFromNative`. Gateway `machine.run` passes the store. Snapshot polls and `packages/tasks` do not. Append a purpose-built redacted event. Do not spread `RunResult` stdout/stderr into the chain. `AuditStore.append` uses a reserved write (`BEGIN IMMEDIATE` plus busy timeout) so two processes sharing persistDir cannot collide on seq.
- KTD6. Do not extend `ScreenshotResult`. Rewrite the agent-visible identity rule onto `RunResult` only. Rationale: live `SCREENSHOT_RESULT_REQUIRED` has no session/job/audit fields. Extending it collides with parked control-contract v2.
- KTD7. Native `openSession` may write Node session metadata. Dual-write of job/task process rows remains forbidden. Rationale: current native ledger split already matches CHE-203 orphan rules.
- KTD8. Do not grow `server.ts`. Do not resurrect `packages/gateway/src/exec.mjs`. Rationale: `exec.mjs` has no importers. `address.mjs` is already live.

### Assumptions

- Laptop ChatGPT/Kater production traffic is gateway HTTP. mcp-compat stdio is compatibility tests and local adapter, not a second production catalog.
- Non-test stdio that returns agent-visible `audit_id` must not mint `device_id` via `newId('dev')`. Tests may inject identity through env or helpers.
- Policy, tasks, and Rust files/audit ports are out of this plan. Optional audit on `_result` must not require `packages/tasks` edits. `machine.task` may keep `audit_id: null`.
- Control-contract v2 fields are out. This work must not invent `request_id` / idempotency keys.

### High-Level Technical Design

Gateway stays the only production MCP catalog. Protocol constructors stay the only writers of envelopes. Jobs remain the process supervisor. Files and audit stay first-party Node engines (CHE-165). mcp-compat wraps those engines.

```mermaid
flowchart TB
  Agent[A1 agent clients]
  GW[A2 commander-gateway]
  DD[A3 commanderd]
  MC[A4 mcp-compat facade]
  Proto[packages/protocol]
  Jobs[packages/jobs]
  Files[packages/files]
  Audit[packages/audit]
  Policy[packages/policy]
  Agent -->|HTTP 3 tools| GW
  Agent -.->|test donor names| MC
  GW --> Policy
  GW --> Jobs
  GW -->|when native| DD
  Jobs --> Proto
  Jobs --> Audit
  MC --> Jobs
  MC --> Files
  MC --> Audit
  Files --> Proto
  Audit --> Proto
```

```mermaid
sequenceDiagram
  participant A as Agent
  participant G as gateway
  participant J as JobSupervisor
  participant U as AuditStore
  participant D as commanderd
  A->>G: machine.run + device_id
  G->>G: requireDeviceAddress
  alt native configured
    G->>D: run
    D-->>G: native result
  else Node fallback
    G->>J: run wait exit
    J-->>G: RunResult pid local
  end
  G->>U: append job event
  U-->>G: audit_id
  G-->>A: structuredContent RunResult
```

```mermaid
flowchart TB
  Start[machine.run] --> Dev{device_id present?}
  Dev -->|no| Fail[MISSING_DEVICE_ID]
  Dev -->|yes| Nat{native bin plus persistDir?}
  Nat -->|yes| Native[commanderd owns child]
  Nat -->|no| Node[JobSupervisor.run]
  Native --> Audit[AuditStore append]
  Node --> Audit
  Audit --> Env[RunResult with audit_id]
```

### Sequencing

U1 freezes the envelope split so later units do not “fix” `ScreenshotResult`. U2 puts `audit_id` on the jobs/gateway path. U3 and U4 collapse mcp-compat identity onto that path. U5 proves HTTP catalog freeze and Node-versus-native field match.

### Implementation Constraints

- Relative ESM imports `../../<pkg>/src/...`. No npm workspaces.
- Tests: `node --test --test-reporter spec`.
- No laptop `cargo` / `rustc`. Native behavior is proven through existing JS tests and env flags.
- Donor golden `tests/golden/donor-current-behavior.test.mjs` locks vendor text. It is not the Commander security spec.

### Sources and Research

- ADR-0001, ADR-0002, ADR-0003, ADR-0004, ADR-0006.
- Audit CHE-163, CHE-164, CHE-165, CHE-166, CHE-203, CHE-213, CHE-162 strip.
- Live seams: `packages/gateway/src/server.mjs`, `packages/jobs/src/supervisor.js` `_result`, `packages/jobs/src/native-runner.js`, `packages/mcp-compat/src/protocol-adapter.js` `pidFromMcpResult` / `wrapStartProcess` / `getCompatAuditStore`, `packages/protocol/src/envelope.js`.
- Related plan: `.compound-engineering/artifacts/plans/2026-08-31-003-feat-rdc-control-contract-cutover-plan.md` (do not implement its v2 slices here).
- Solutions: `.compound-engineering/artifacts/solutions/conventions/merge-gate-is-not-review-decision-or-combined-status.md` for land, not for runtime.
- External research skipped. Local ADRs and recent gateway/jobs/policy packages already define the contract.

---

## Implementation Units

### U1. Freeze RunResult versus ScreenshotResult field split

- **Goal:** Tests and `docs/protocol/v1.md` state that `RunResult` owns address plus `audit_id`, and `ScreenshotResult` does not gain those fields.
- **Requirements:** R7. KTD6.
- **Dependencies:** none.
- **Files:**
  - `docs/protocol/v1.md`
  - `tests/protocol/envelope.test.mjs`
  - `tests/protocol/schema.test.mjs`
  - `packages/protocol/src/envelope.js` only if a comment or export name is required for the test to pin the split.
- **Approach:**
  1. Pin `RUN_RESULT_REQUIRED` versus `SCREENSHOT_RESULT_REQUIRED` in tests.
  2. Assert decode rejects a screenshot object that carries `job_id` or `audit_id` as required.
  3. Update protocol doc to match. Do not add fields.
- **Execution note:** Test-first on the existing constructors.
- **Patterns to follow:** `packages/protocol/src/envelope.js` required-key lists. `tests/protocol/envelope.test.mjs`.
- **Test scenarios:**
  - Happy path: `createRunResult` with persist-style ids includes `audit_id` in the required key set.
  - Happy path: `createScreenshotResult` round-trips without `session_id` / `job_id` / `audit_id`. Covers AE5.
  - Edge: extra screenshot keys other than `image_omit_reason` still fail decode as today.
- **Verification:** `npm run test:protocol` green. Doc sentence matches the two required-key lists.

### U2. Wire AuditStore into jobs and gateway RunResult

- **Goal:** Node and native `machine.run` result builders append audit and set non-null `audit_id` when persistDir is set.
- **Requirements:** R6, R9, R10. KTD5, KTD7.
- **Dependencies:** U1.
- **Files:**
  - `packages/jobs/src/supervisor.js`
  - `packages/jobs/src/native-runner.js`
  - `packages/audit/src/store.js`
  - `packages/audit/src/index.js`
  - `packages/gateway/src/server.mjs`
  - `tests/jobs/` (extend existing supervisor/native tests)
  - `tests/audit/` (path SSOT)
  - `tests/gateway/` (new or extend run envelope coverage)
- **Approach:**
  1. Default the store to `$persistDir/audit.sqlite`. Standalone persistDir is `COMMANDER_JOBS_DIR`.
  2. Accept `COMMANDER_AUDIT_PATH` only when it is a non-memory filesystem path that passes isolated-audit checks. `:memory:` with persistDir configured is a structured failure, not a successful `aud_*` id.
  3. Thread an optional `AuditStore` into `_result` and `runResultFromNative`. Gateway `machine.run` passes it. `JobSupervisor.snapshot()` and `packages/tasks` do not.
  4. Append only on terminal wait decisions (`exited`, `signaled`, `timeout`, `failed`). Snapshot polls do not write a new chain event.
  5. Build a purpose-built event (type, action, status, address, principal, redacted command/outcome). Do not spread stdout, stderr, env, or secrets keys into append. Do not `putBlob` raw streams.
  6. `append` uses a reserved write plus busy timeout. Two processes on the same file must not collide on seq.
  7. When persistDir is configured, success and command-failure `machine.run` return non-null `audit_id`. Unwritable audit is a structured failure, not `audit_id: null` success.
  8. Keep native job rows off Node `runtime.json`. Leave session `openSession` as allowed metadata.
- **Execution note:** Start with a failing gateway/jobs test that `audit_id` is non-null after `machine.run` with persistDir.
- **Patterns to follow:** `packages/mcp-compat/src/protocol-adapter.js` `appendAudit` plus `packages/audit` hash-chain. Gateway already uses `createRunResult` for `structuredContent`.
- **Test scenarios:**
  - Happy path: Node `JobSupervisor` run with persistDir writes SQLite and returns `audit_id`. Covers AE4.
  - Happy path: native result builder with persistDir and a passed store also returns non-null `audit_id`.
  - Edge: `COMMANDER_AUDIT_PATH` override to an isolated file wins over persistDir default.
  - Error: persistDir configured but `COMMANDER_AUDIT_PATH=:memory:` → structured failure, not a durable-looking id.
  - Error: persistDir configured but audit file unwritable → structured failure, not `audit_id: null` success.
  - Edge: `snapshot()` / idle wait does not append a new chain event.
  - Edge: `runResultFromNative` without a store (task poll path) keeps `audit_id` null.
  - Integration: FTS on the new event sees the redacted summary and does not index secrets from env. Append rejects events that contain stdout, stderr, env, or secrets keys.
  - Integration: two processes append to the same `audit.sqlite` without duplicate seq.
- **Verification:** `npm run test:jobs`, `test:audit`, and the touched gateway tests green.

### U3. Collapse mcp-compat process identity onto the supervisor

- **Goal:** Compat process wrap uses adopted `job_id`, structured pid, and supervisor status. Terminal maps are keyed by `job_id`.
- **Requirements:** R2, R3, R5. KTD3, KTD4.
- **Dependencies:** U2.
- **Files:**
  - `packages/mcp-compat/src/protocol-adapter.js`
  - `packages/mcp-compat/src/terminal-manager.ts`
  - `packages/mcp-compat/src/handlers/terminal-handlers.ts`
  - `packages/mcp-compat/src/tools/process.ts`
  - `packages/mcp-compat/src/tools/improved-process-tools.ts`
  - `tests/protocol/mcp-adapter.test.mjs`
  - `tests/jobs/mcp-seam.test.mjs`
  - `tests/golden/exec.test.mjs` and `tests/golden/lib/session.mjs` if they assert PID-from-text.
- **Approach:**
  1. Remove the `/PID (-?\d+)/i` branch and the `/Process (exited|finished)|✅/i` status branch.
  2. Copy `device_id`, `session_id`, `job_id`, pid, and status from the adopted supervisor job / `CommandExecutionResult`.
  3. Stop calling `newId('job')` and discarded `createJob` inside `wrapStartProcess`.
  4. Re-key `terminal-manager` lookups to `job_id`. Pid stays a local attribute. Keep a pid secondary index if donor tools still resolve by pid.
  5. Accept an injected supervisor and injected `AuditStore` when the gateway process hosts the facade. Otherwise `getSharedSupervisor()` plus shared persistDir.
- **Execution note:** Add characterization coverage for current wrap output before changing `terminal-manager`.
- **Patterns to follow:** `JobSupervisor.adopt` and `packages/jobs/src` address helpers. Do not add tools to `server.ts`.
- **Test scenarios:**
  - Happy path: wrap after adopt → envelope `job_id` equals supervisor job. Covers AE2.
  - Happy path: pid on the envelope equals `child.pid`, not a regex from stdout that contains `PID 1`.
  - Happy path: status comes from the supervisor job, not from stdout containing `Process exited`.
  - Edge: missing structured pid/`job_id` → fail closed, no text fallback.
  - Error: stdout containing `PID 999` while real pid is 123 → envelope pid is 123.
  - Integration: when a supervisor is injected, cancel by address affects the same job the wrap returned.
- **Verification:** `npm run test:protocol`, `test:jobs`, `test:golden` for the touched files.

### U4. Stop minting compat identity and `:memory:` audit in non-test runs

- **Goal:** Compat identity and audit path follow the same device and persistDir rules as gateway.
- **Requirements:** R3, R8, R9, R13. KTD5.
- **Dependencies:** U2, U3.
- **Files:**
  - `packages/mcp-compat/src/protocol-adapter.js`
  - `packages/jobs/src/identity.js`
  - `packages/files/src/engine.js`
  - `packages/files/src/paths.js`
  - `packages/mcp-compat/src/tools/filesystem.ts`
  - `packages/mcp-compat/src/handlers/filesystem-handlers.ts`
  - `packages/mcp-compat/src/terminal-manager.ts`
  - `tests/files/`
  - `tests/audit/`
- **Approach:**
  1. Resolve persistDir from `COMMANDER_JOBS_DIR`. Audit file is `$persistDir/audit.sqlite` unless a valid `COMMANDER_AUDIT_PATH` override is set. `:memory:` only through the test reset helper.
  2. When co-hosted, use the injected gateway `AuditStore`. Do not open a second handle on the same file.
  3. Fail closed on missing non-test device identity in `getLocalIdentity` / `getSharedSupervisor` / `getCompatIdentity` before spawn and before FileEngine mutation. Tests inject `COMMANDER_DEVICE_ID` or a helper.
  4. If `COMMANDER_DEVICE_ID` disagrees with the supervisor device, fail closed.
  5. Keep FileEngine wrap `snapshot_id` from the engine. Compat file success/failure still returns protocol `structuredContent`. Do not add file tools to the HTTP catalog.
- **Patterns to follow:** `packages/files/src/paths.js` empty-allowlist deny. Existing `wrapFileWrite` snapshot threading.
- **Test scenarios:**
  - Happy path: with persistDir, compat file write returns engine `snapshot_id` and a durable `audit_id`.
  - Happy path: file wrap `structuredContent` is a protocol envelope, not terminal-text recovery.
  - Edge: empty `allowedDirectories` denies write. Covers R8.
  - Error: unset device identity in non-test path fails closed before spawn or write. Covers AE7.
  - Error: unset `COMMANDER_DEVICE_ID` does not yield a durable `audit_id` on a minted `dev_*` address.
  - Edge: `resetCompatProtocolForTests` still uses an isolated store so unit tests do not share a chain.
- **Verification:** `npm run test:files`, `test:audit`, and mcp-compat-touching protocol tests green.

### U5. Prove HTTP catalog freeze and envelope parity

- **Goal:** Gateway HTTP stays a three-tool catalog. Node and native `machine.run` match on protocol fields. CHE-162 stays green.
- **Requirements:** R1, R2, R3, R4, R10, R11, R12. KTD2, KTD8.
- **Dependencies:** U2, U3, U4.
- **Files:**
  - `packages/gateway/src/server.mjs`
  - `packages/gateway/src/address.mjs`
  - `tests/gateway/` (list, address, run envelope)
  - `tests/egress/`
  - `tests/golden/donor-current-behavior.test.mjs` (do not turn into Commander spec)
- **Approach:**
  1. Assert `tools/list` names. Assert unknown tool names fail.
  2. Assert missing `device_id` and PID-only routing still fail closed.
  3. Decode `structuredContent` with `decodeRunResult`. Fail if pid/`audit_id` are recovered only from text.
  4. Compare Node fallback versus native on status, address, cursors, and `audit_id` presence. PID may differ.
  5. Keep egress interceptor and donor-golden as vendor locks.
- **Execution note:** Prefer behavior tests over more source-string locks.
- **Patterns to follow:** `tests/gateway/streamable-http.test.mjs`, `packages/gateway/src/address.mjs` `PID_ONLY_ROUTING_FORBIDDEN`.
- **Test scenarios:**
  - Happy path: `tools/list` is the three names. Covers AE1.
  - Happy path: `machine.run` `structuredContent` decodes as `RunResult` with `audit_id`.
  - Error: no `device_id` → fail closed. Covers AE3.
  - Error: PID-only args → `PID_ONLY_ROUTING_FORBIDDEN`.
  - Error: capability deny → structured `POLICY_DENIED` (or existing policy code), not a blocked-command string.
  - Integration: native configured → envelope field match versus Node fallback as in F2. Covers AE6 via existing orphan tests plus this parity check.
  - Integration: egress tests still pass after mcp-compat edits.
- **Verification:** `npm run test:gateway`, `test:egress`, `test:golden`, `npm run lint`.

---

## Verification Contract

| Gate | Command | Applies to | Done signal |
| --- | --- | --- | --- |
| Protocol | `npm run test:protocol` | U1, U3 | Required-key split and wrap identity tests pass |
| Jobs | `npm run test:jobs` | U2, U3 | `audit_id` on supervisor/native; mcp-seam address match |
| Files | `npm run test:files` | U4 | Engine snapshot + fail-closed allowlist |
| Audit | `npm run test:audit` | U2, U4 | Path SSOT, chain, redaction |
| Gateway | `npm run test:gateway` | U2, U5 | Three-tool list, device gate, decodeable `RunResult` |
| Egress | `npm run test:egress` | U3–U5 | No new donor destinations |
| Golden | `npm run test:golden` | U3, U5 | Commander invariants green. Donor lock still vendor-only |
| Lint | `npm run lint` | all | `node --check` on listed entries |

Do not treat `tests/golden/donor-current-behavior.test.mjs` as security acceptance.

---

## Definition of Done

- R1–R13 are traced to a unit and covered by a named scenario or an explicit non-goal.
- Production `machine.run` with persistDir returns non-null `audit_id` on a decodeable `RunResult`.
- Compat wrap no longer recovers status, pid, or `job_id` from terminal text and no longer mints a second `job_id`.
- `ScreenshotResult` schema is unchanged.
- `server.ts` tool catalog did not grow.
- `machine.task` envelopes are unchanged (`audit_id` may stay null).
- CHE-162 egress tests pass.
- Abandoned spikes (extra MCP tools, resurrected `exec.mjs`, ScreenshotResult field creep) are absent from the diff.
- Merge uses the exact-head latch: named `merge-gate` SUCCESS plus independent APPROVE on the same `headRefOid`.

---

## System-Wide Impact

Agents keep one catalog. Cursor/Codex must not gain a live donor tool zoo via stdio while ChatGPT/Kater stay on three HTTP tools. Audit becomes a shared device-path chain for HTTP and compat, which is the CHE-165 Node evidence plane `commanderd` can call later. Native process/search ownership is unchanged.

---

## Risks and Dependencies

| Risk | Mitigation |
| --- | --- |
| Dual supervisors cancel different jobs | KTD3 inject/share. U3 cancel-by-address test |
| Dual `AuditStore` writers on one file | Injected store when co-hosted. Reserved write plus busy timeout. U2 two-process test |
| Golden donor tests become the security spec | U5 keeps them as vendor locks. ADR-0003 |
| Native versus Node split brain | KTD7. Cite existing `reconcile_native_orphans` tests |
| CHE-162 regression while editing mcp-compat | U5 egress gate |
| Collision with control-contract v2 | Scope boundary. No `request_id` / leases here |
| Treating Node as daemon SSOT | R10. Native owns process/search when configured |
| Unconditional audit append on `_result` | Optional store. Snapshot and tasks stay null |

---

## Alternative Approaches Considered

- **Cut/quarantine the 23–24 Aug files.** Rejected in session. Jobs and protocol are live gateway seams.
- **Wait for control-contract v2 before touching envelopes.** Rejected. ADR-0001 is already accepted. v2 adds request identity, not the PID/audit gap.
- **Expose file/search/audit as new HTTP tools.** Rejected. Splits agent catalogs and grows Kater surface.

---

## Documentation / Operational Notes

- Update `docs/protocol/v1.md` only for the RunResult versus ScreenshotResult split and `audit_id` on `machine.run`.
- No fleet apply. No vendor Desktop Commander restart.
- Overlay `work_engine_mode` stays off. This plan is code in the Commander repo.
