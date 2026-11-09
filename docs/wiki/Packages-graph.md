# Graph (control spine)

## Purpose

`@chefgroep/commander-graph` is the serverless control spine: a request is a
walk on a catalog graph. It verifies explicit addressing before any device call
proceeds; it does not grant capabilities, read command text or replace host
policy. Decisions: ADR-0025 (spine, resident leaf), ADR-0026 (allowlisted
source-graph control steps), ADR-0027 (hash-chained walk), ADR-0028 (native
daemon stays bus-free).

## Model

Most catalog nodes are serverless: no standing process and zero idle invocation
cost. `commanderd` is the only resident node; the runtime never starts it and
rejects any `residentHandler`. An effect walk ends in a handoff that echoes the
caller's `device_id` unchanged — a value matching only after trimming is
rejected, and command text is rejected from own keys, non-enumerable keys,
nested values and foreign prototypes.

Each step digest covers the previous digest, so a substituted middle step
changes every later digest. The resident leaf is on the chain and is not
invoked.

## Two hosts

- **gateway** — combo host: the existing gateway process walks the spine, then
  its current device path performs the handoff.
- **worker** — serverless host (`./worker`): `GET /graph` describes the catalog,
  `POST /graph/plan` returns the walk including a commanderd handoff and does
  not invoke the device. Loopback URLs only; 16 KiB request bound; malformed
  JSON/UTF-8/nesting fail closed.

The checked-in `docs/graph/` agent graph stays evidence and is never executed.
Only allowlisted source-graph module ids may be visited as a control step.

## Modification

Change the catalog, allowlist and walk hashing together; the digest contract is
consensus-critical between hosts. Keep fields outside the control input
rejected so command text, environment and secrets never enter the walk.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/graph/src/catalog.js` | Catalog node/step definitions |
| `packages/graph/src/project.js` | Source-graph projection (forced `executable: false`) |
| `packages/graph/src/runtime.js` | Walk verification and handoff |
| `packages/graph/src/worker.mjs` | Loopback serverless host |
| `tests/graph/*.test.mjs` | Spine rejection and handoff tests |

## Scope and history

5 source files; 4 graph test files. See [measurement limits](By-the-Numbers.md).
