# Monitoring

Use local health, release identity and redacted audit records to inspect Commander. Optional diagnostics are deliberately narrow and do not provide a general metrics/tracing platform.

## Local signals

`packages/gateway/src/cli.mjs` emits JSON ready/stopped events with device identity, route count, enabled surfaces and bind details. Do not turn these into environment dumps.

`GET /healthz` in `packages/gateway/src/server.mjs` includes status, native availability, persistence summaries, lost/running counts and startup-bound release identity. `packages/jobs/src/runtime-health.js` can report degraded while ok is true; consumers requiring native readiness must examine execution_mode and the detailed fields.

`deploy/linux/doctor-health.mjs` and `deploy/linux/doctor.sh` support installed-runtime diagnostics. `scripts/fleet-inventory.mjs` collects read-only drift evidence, with schemas in `docs/fleet-inventory.schema.json`. A configured or staged artifact is not necessarily the process running now. The gateway CLI also reports enabled optional surfaces (app UI, connect UI, graph worker, target providers) in its startup summary.

## Audit queries

`packages/audit/src/store.js` supports event queries, redacted FTS5 and chain verification. `scripts/audit-executions.mjs` is the execution-oriented CLI. Retain stable audit/snapshot references rather than copying raw terminal output into issue trackers.

## Optional diagnostics

`packages/gateway/src/observability.mjs` lazy-loads configured Sentry and PostHog clients. Sentry only accepts four synthetic gateway operation categories; PostHog only admits analytics_initialized with fixed service/build tags. Traces, profiles, logs, breadcrumbs, replay and per-tool analytics are disabled. Setup/transport failure does not change serving behavior, and shutdown is bounded.

No repository-backed dashboard, SLO threshold or paging policy was established by the inspected implementation. Do not invent them from optional SDK dependencies. See `docs/adr/ADR-0018-opt-in-gateway-observability.md` for the exception's scope.

Next: [debugging](Development-Debugging.md), [audit](Packages-audit.md) and [configuration](Reference-Configuration.md).
