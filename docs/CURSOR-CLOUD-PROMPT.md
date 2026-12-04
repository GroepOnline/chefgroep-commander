# Cursor Cloud execution prompt — Commander bootstrap

> Historical design prompt, not a current acceptance or deployment procedure. Where this prompt says *stateless*, it means the gateway does not own durable device execution state; current legacy MCP sessions are held in process memory. See [Architecture](ARCHITECTURE.md) and [Operations](COMMANDER-OPERATIONS.md).

You are the lead engineer for `GroepOnline/chefgroep-commander`.

Your job is not to make a cosmetic privacy fork of Desktop Commander. Build the evidence-backed bootstrap for a first-party ChefGroep distributed execution substrate that can later replace it.

## Repositories and planning

Target repository:

- `GroepOnline/chefgroep-commander`

Donor/reference repositories:

- `wonderwhy-er/DesktopCommanderMCP` — primary donor/behavior reference; start from release/version `0.2.47` and resolve the exact commit SHA.
- `delano/DesktopCommanderMCP-with-privacy` — research/diff reference only. Do not copy code from it until you separately verify its license/provenance.

Linear:

- project: `ChefGroep Commander`
- start with `CHE-161`
- then `CHE-162`
- subsequent architecture lanes: `CHE-163` through `CHE-168`

Read the repository source-of-truth first:

1. `AGENTS.md`
2. `README.md`
3. `docs/ARCHITECTURE.md`
4. `docs/SECURITY.md`
5. `docs/ROADMAP.md`
6. `docs/UPSTREAM-BASELINE.md`
7. `THIRD_PARTY.md`

Do not reinterpret the project back into 'Desktop Commander with some features removed'. MCP is an adapter/facade. The future core is a daemon + protocol + stateless gateway.

## Non-negotiable safety boundary

Do **not** modify, uninstall, reconfigure, restart or replace the currently installed Desktop Commander process/service on any ChefGroep machine in this bootstrap lane.

Do not mutate production Cloudflare, Tailscale, Kater, ChefShare, Brain or fleet configuration yet.

Work only in this repository and disposable/local test environments. If validation needs a live host, create a separate isolated canary process/port with no production traffic and document it before use.

Never expose credentials or full environment dumps in commits, logs, issues or artifacts.

## Architectural target

The target is:

```text
ChatGPT / Cursor / Codex / Kater
              |
        MCP/HTTP adapters
              |
      commander-gateway
  stateless auth/policy/routing
              |
      private network routing
              |
          commanderd
 PTY | jobs | files | search
 audit | snapshots | policy
              |
           host OS
```

External access will later use Cloudflare Access/Tunnel. Gateway-to-device traffic will later use Tailscale/private routing. Cloudflare is not the execution backend. Device daemons must not require public inbound ports.

The gateway must remain horizontally scalable/stateless. Durable execution state belongs to the device daemon.

Session and job identity must be explicitly device-scoped:

```text
<device_id>/<session_id>/<job_id>
```

Never route durable work by PID alone or by an implicit 'default device'.

## Key product difference: fewer agent round trips

Current remote terminal workflows force models through repeated cycles such as:

```text
start
read output
send input
read output
send input
read output
```

Commander must evolve toward two primitives:

### `machine.run`

One deterministic call that can:

- select device/session;
- run command in persistent shell state;
- stream output while executing;
- wait for `exit`, `regex`, `idle` or `timeout`;
- return a complete structured result;
- optionally capture file mutations/snapshot evidence.

### `machine.task`

A later bounded autonomous execution primitive. One external call may internally perform multiple run/read/edit/test iterations until an explicit completion condition is satisfied. It must have hard budgets for wall time, steps, capabilities and affected paths. Do not implement an unbounded self-loop.

Do not try to fake `machine.task` by hiding infinite polling in an MCP request.

## Phase A — CHE-161: donor audit and golden baseline

Do this before aggressive deletion.

### A1. Resolve and pin donor

Resolve exact upstream SHA for Desktop Commander MCP `0.2.47`.

Record:

- repository URL;
- tag/version;
- exact commit SHA;
- package version;
- upstream license;
- date pinned.

Store this in `docs/audit/UPSTREAM-PIN.md` and a machine-readable file such as `upstream.lock.json`.

Preserve the exact MIT notice already present under `LICENSES/`.

### A2. Bring donor source into the working branch reproducibly

Choose a method that keeps provenance clear. Acceptable options include a vendor snapshot/subtree or a reproducible import script. Prefer a structure that allows us to delete donor code later without losing its source commit provenance.

A reasonable temporary layout is:

```text
vendor/upstream-desktop-commander/
packages/mcp-compat/
crates/protocol/
crates/commanderd/
docs/audit/
docs/adr/
```

Do not prematurely rewrite everything into Rust before you have behavior evidence.

### A3. Full component inventory

Find and classify every meaningful subsystem:

- MCP transport/server setup;
- terminal/PTy/session management;
- process execution and background process handling;
- file read/write/edit operations;
- search/ripgrep wrapper/install behavior;
- config and allowed-directory behavior;
- telemetry/capture/usage tracking;
- A/B tests and remote feature flags;
- onboarding/feedback/browser flows;
- hosted remote/Supabase code;
- PDF/Excel/image/UI/document helpers;
- auto-update/version-check behavior;
- environment inheritance and secret handling;
- every HTTP/WebSocket/external network client;
- any install/postinstall binary download.

Create `docs/audit/COMPONENT-INVENTORY.md` with four dispositions:

- KEEP TEMPORARILY
- REWRITE
- REMOVE
- INVESTIGATE

For every `REMOVE`, state what behavior is intentionally lost. For every `REWRITE`, state what compatibility test protects the intended workflow.

### A4. Egress audit

This is critical.

Use static search plus runtime tests to enumerate every external destination/host/protocol the donor may contact during:

- initialization;
- first tool call;
- process execution;
- file operations;
- search;
- config read/write;
- shutdown;
- error paths.

Produce:

- `docs/audit/EGRESS.md`
- an automated test/harness that can fail if unexpected external egress occurs.

Do not simply grep for `fetch`. Inspect SDKs, WebSockets, Supabase clients, analytics libraries, browser-open helpers, update checks and install hooks.

### A5. Golden behavior tests

Before deleting donor code, capture the useful workflows we want to preserve:

- one-shot command execution;
- persistent shell cwd across calls;
- persistent env overlay across calls where intentionally supported;
- background process lifecycle;
- timeout/cancel semantics;
- incremental output reading;
- file read;
- file write;
- exact/unique edit;
- recursive basic search;
- allowed-directory enforcement;
- configuration loading.

Tests must not assert bugs as desired behavior. When you find questionable behavior, document it separately.

### A6. Security observations

Audit specifically for:

- broad `process.env` inheritance;
- secrets ending up in logs/history/telemetry;
- command blocklist bypasses;
- symlink/path traversal around allowed directories;
- shell metacharacter/string parsing assumptions;
- PID collision or multi-device routing ambiguity;
- orphan/zombie child processes;
- file writes that can be partially committed;
- implicit fallback to home directory/full filesystem;
- remote URLs or auth material sent to third parties.

Record findings in `docs/audit/SECURITY-FINDINGS.md` with severity, evidence and proposed Commander fix. Do not publish real secret values.

### A7. ADRs

Create at least:

- ADR-0001: Commander is daemon/protocol/gateway, MCP is facade.
- ADR-0002: gateway stateless, device daemon owns durable execution state.
- ADR-0003: capability security, command regex is only a UX guard.
- ADR-0004: no external ripgrep binary; final search is embedded in native daemon.
- ADR-0005: ChefShare is evidence/snapshot plane, Brain is semantic reference plane.

## Phase B — CHE-162: strip donor aggressively, but only after baseline exists

After CHE-161 acceptance evidence is committed, begin the stripping lane.

Remove from the runtime/core:

- telemetry capture;
- usage tracker;
- tool tracking;
- A/B testing;
- vendor feature flags;
- feedback/onboarding callbacks;
- hosted remote/Supabase coupling;
- promotional/browser flows;
- PDF/Excel/image/UI helpers not needed by a headless execution substrate;
- external ripgrep executable/package/download/install path;
- silent self-update/source update behavior.

Search the entire dependency graph after code deletion. Remove now-unused dependencies from package manifests and lockfiles. Re-run an egress audit after install and normal execution.

### Search replacement

Do not make a naive Node filesystem regex walker the permanent architecture.

For CHE-162 only, if compatibility requires it, implement a deliberately small Node recursive regex search fallback with:

- path root;
- glob/extensions filter;
- ignore handling sufficient for tests;
- cancellation/limits;
- bounded output;
- no fuzzy search;
- no external binary.

Mark it transitional. The final implementation belongs inside Rust `commanderd`, using embedded crates/primitives rather than spawning a separately installed `rg` executable.

## Phase C foundations — only if A/B are clean and time remains

Do not skip M0 to chase future architecture. If M0 is fully evidenced, you may scaffold CHE-163 without implementing the whole roadmap.

### Versioned protocol

Define implementation-independent types for:

- devices;
- principals/capabilities;
- sessions;
- jobs;
- execution requests;
- progress events;
- result envelopes;
- file mutations;
- snapshots;
- audit references.

A target execution result should contain at least:

```json
{
  "status": "exited",
  "exit_code": 0,
  "stdout": "bounded window",
  "stderr": "",
  "stdout_cursor": 0,
  "stderr_cursor": 0,
  "duration_ms": 0,
  "cwd": "/path",
  "host": "host",
  "device_id": "device",
  "session_id": "session",
  "job_id": "job",
  "pid": 123,
  "files_changed": [],
  "snapshot_id": null,
  "audit_id": "event"
}
```

Do not dump unlimited stdout/stderr into every result. Design cursor/blob retrieval from the beginning.

### Audit foundation

SQLite is acceptable as the local daemon store/index.

Requirements:

- every meaningful call gets an event;
- principal/device/session/action/timestamps/result are recorded;
- file mutations are referenced;
- raw secrets are redacted before persistence;
- FTS5 indexes safe summaries/metadata, not arbitrary raw environment/output;
- events are hash chained using canonical serialization;
- add verification tooling/tests;
- design for periodic signed checkpoints later.

Do not describe ordinary mutable SQLite tables as magically append-only. Enforce the rule in code/schema/tests.

## Future implementation constraints to preserve while scaffolding

### Process management

Future `commanderd` must provide:

- persistent PTY sessions;
- cwd/env continuity;
- background job IDs;
- process-group supervision;
- poll/cancel/timeout/auto-kill;
- streaming output;
- no zombies/orphans;
- strict device affinity.

Rust is the target for the always-on daemon. TypeScript may remain a temporary compatibility adapter.

### File mutations

Future write/edit contract:

1. read with content hash;
2. prepare mutation;
3. validate `expected_hash`;
4. validate occurrence count;
5. optional/required dry-run diff;
6. persist content-addressed pre-image;
7. write temp file;
8. fsync;
9. atomic rename;
10. parent fsync when supported;
11. append audit event.

Stale/concurrent writers must fail rather than silently overwrite.

### Security

Do not build security around blocked command strings.

Model capabilities such as:

```text
fs.read:/srv/foo/**
fs.write:/srv/foo/**
process.exec:sandboxed
process.exec:trusted
process.signal:own
network.egress:none
network.egress:restricted
secrets.use:<name>
system.service:restart:<pattern>
```

The daemon must eventually construct child environments from an allowlist. Do not inherit all service env by default.

Plan Linux isolation classes using a dedicated service user, process groups/cgroups and, where useful, namespaces/seccomp/Landlock. Trusted host-admin execution can exist, but only as an explicit high-privilege capability.

### Remote architecture

Do not implement a new Supabase clone.

Later architecture:

```text
external MCP client
 -> Cloudflare Access/Tunnel
 -> stateless Commander gateway
 -> Tailscale/private network
 -> commanderd
```

Cloudflare handles edge/auth. Tailscale handles private routing. Device daemons remain non-public. Device identities should move toward keypairs/authenticated channels rather than one shared long-lived bearer token.

### ChefShare + Brain

Do not mix snapshot storage and semantic memory.

ChefShare later stores:

- pre/post content hashes;
- content-addressed blobs;
- patches;
- changed-file manifests;
- task evidence;
- revert material.

Brain later stores compact facts such as:

```text
Deploy X on az-01 succeeded; tests passed; audit=<id>; snapshot=<id>; commit=<sha>.
```

Brain must not become a dump for 20 MB terminal output or backup files.

### Kater

Commander is an overlay/adapter family behind Kater/chains. Preserve Kater's compact native gateway surface. Do not expose dozens of Commander internals as new native tools merely because they exist.

## Repository quality bar

Use small, understandable commits. A suggested sequence:

1. `audit: pin Desktop Commander 0.2.47 donor`
2. `test: add donor golden behavior harness`
3. `audit: document egress and security findings`
4. `docs: record Commander ADRs`
5. `refactor: remove telemetry and vendor callbacks`
6. `refactor: remove hosted remote and document bloat`
7. `refactor: remove external ripgrep dependency`
8. `test: prove stripped runtime has zero unexpected egress`
9. `proto: scaffold Commander protocol` only if M0 is complete.

Do not combine the entire donor import, deletion and Rust rewrite into one unreadable commit.

## CI

Create a lightweight CI baseline suitable for private/local-runner constraints:

- formatting/lint/typecheck as applicable;
- unit/golden tests;
- license/provenance check;
- unexpected-egress test where deterministic in CI;
- no heavyweight scans that require unavailable paid quota;
- avoid needless CI duplication on draft work if repository policy supports that.

Do not add a SaaS scanner solely because the donor had one.

## Deliverables for the first PR

Open a draft PR tied to CHE-161 as soon as the donor pin/audit skeleton is present. Keep working on it until CHE-161 acceptance is met.

The PR must contain:

- exact donor pin;
- provenance/license evidence;
- component inventory;
- egress map + automated check/harness;
- security findings;
- golden behavior tests;
- initial ADR set;
- clear statement that production fleet services were untouched;
- follow-up checklist pointing to CHE-162.

After CHE-161 is reviewable, either stop at the clean milestone boundary or open a separate CHE-162 branch/PR for stripping. Do not bury both phases in one giant PR if reviewability suffers.

## How to handle discoveries

If the donor contains something better than expected, keep the behavior if it aligns with Commander but do not retain unnecessary architecture around it.

If the donor contains unsafe behavior, write a regression test that demonstrates the undesired behavior or the Commander invariant, then replace it.

If the repository docs are wrong because direct source evidence disproves an assumption, do not silently ignore them. Add an ADR/update explaining the evidence and why the architecture should change.

If you find credentials/secrets, stop printing them, redact evidence, and continue the audit using metadata only.

## Final execution rule

Be aggressive about deleting donor bloat after evidence exists. Be conservative about production mutation. Optimize for a small, auditable, always-on execution core that is materially faster, safer and easier for agents to use than Desktop Commander — not for source-code similarity to the donor.