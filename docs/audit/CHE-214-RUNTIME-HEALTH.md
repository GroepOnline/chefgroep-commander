# CHE-214 runtime health and cutover diagnostics

Issue: [CHE-214](https://linear.app/chefgroepp/issue/CHE-214). Stacked after CHE-203 process/task ownership and CHE-213 native search.

This document is **merged-source evidence**, not canary or fleet proof.

## Latch tuple

| Field | Value |
| --- | --- |
| PR | [#24](https://github.com/GroepOnline/chefgroep-commander/pull/24) |
| State | MERGED 2026-08-30T17:14:24Z |
| Latched PR-head OID | `2639591f7b579c0af25471ac112e6b38bc4a74c8` |
| Squash on `main` | `e96624f9cce958a06ea9bb6fa23d5e8cc3ff0cb0` |
| Runtime artifact selector | post-merge squash SHA or release digest — **not** `2639591` |

The latched PR-head OID is merge evidence only. CHE-199/CHE-200 must pin `e96624f` (or a later Outcome A head) plus the immutable artifact digest.

## Contract

`/healthz` now separates service liveness from runtime readiness. It reports `healthy`, `degraded`, or `unhealthy` plus provider-neutral execution mode, native availability, persistence/ledger state, running/lost counts and reason codes. No secret values or native/state paths are returned.

Compatibility mode remains usable and returns HTTP 200 with `ok=true`, but is explicitly `degraded`. A configured native binary that is unavailable, native mode without required persistence, corrupt runtime state, or wrong-device state is `unhealthy`. Lost runtime records are visible as degraded evidence.

## Doctor gate

`deploy/linux/doctor.sh --require-native` and `remote-doctor.sh --require-native` fail unless the runtime is actually native. They also fail on lost runtime records unless `--allow-lost` is supplied as an explicit acknowledgement. Ordinary doctor mode reports compatibility degradation without pretending production cutover readiness. If `/healthz` is down (including JobSupervisor fail-closed startup on corrupt/wrong-device ledgers), doctor still prints `listen=` and `vendor_desktop_commander=` and reads ledger files offline via `doctor-health.mjs --offline`. `/healthz` itself stays fail-closed and is not weakened.

## Packaging blocker discovered

The current CHE-198 immutable runtime tarball contains Rust source but no compiled `commanderd` binary, and existing installers do not set `COMMANDER_COMMANDERD_BIN`. Therefore a source/runtime install remains compatibility mode even though native code exists. CHE-215 owns platform-native immutable artifacts and activation. CHE-214 intentionally exposes this gap instead of hiding it. The CHE-215 lane adds schema-v2 native artifacts and production activation; until that stack lands, current main remains compatibility-by-default.

## Merge evidence

PR #24 (CHE-214) merged 2026-08-30. Squash commit on main: `e96624f9cce958a06ea9bb6fa23d5e8cc3ff0cb0`. This merge evidence is source-landed only; canary proof requires separate CHE-199 execution evidence.

## What this does not prove

- Vendor-off on any host
- Fleet convergence
- CHE-196 completion
