# Debugging

Start with bounded diagnostics and classify the failing layer before restarting anything. A configured service, a reachable port and a healthy native runtime are different observations.

## Triage order

1. Read the exact-head CI job and runner contract in `.github/workflows/ci.yml`.
2. For runtime acceptance, record the loaded release identity and expected artifact digest.
3. Inspect `/healthz` JSON for runtime mode, native availability, persistence status and degraded reasons.
4. Follow the specific protocol error or failed ledger category.
5. Use host-level inspection only when the declared lane is unavailable or the runner itself is failing.

Do not kill the shared loopback gateway by name. Do not replace vendor services as a debugging shortcut.

## Common symptoms

| Symptom | Likely layer and source |
| --- | --- |
| HTTP 200 but unhealthy/degraded JSON | `packages/jobs/src/runtime-health.js`: persistence, native probe or lost/corrupt records. |
| Missing/unknown MCP session | Reinitialize and retain the new header; `packages/gateway/src/server.mjs`. |
| Session identity mismatch | Caller identity differs from initialization; `packages/gateway/src/oauth.mjs`. |
| Native binary exists but is unusable | Executability or binary compatibility; `packages/jobs/src/runtime-health.js` probes usage behavior. |
| WORKSPACE_CHANGED or STALE_HASH | Reinspect state rather than overwrite; `packages/files/src/workspace-guard.js` and `packages/files/src/errors.js`. |
| Remote route ineligible | Lifecycle, host/adapter health or capability gate; `packages/gateway/src/remote-router.mjs`. |
| FTS5/TypeScript capability error | Use supported Node; `scripts/local-verify.mjs` checks before tests. |
| `ENOTEMPTY` while a test removes a temporary git repository | A successful fixture commit started detached `git maintenance run --auto`; set `maintenance.auto=false` in the fixture. See `.compound-engineering/artifacts/solutions/ci/git-auto-maintenance-races-fixture-cleanup.md`. |
| Portal denied/cancelled | Respect desktop authority; `packages/screen/src/xdg-portal.mjs`. |

## Recovery evidence

Use `deploy/linux/doctor.sh` and `deploy/linux/doctor-health.mjs` for the documented installed-runtime checks. `scripts/audit-executions.mjs` queries redacted execution records. Preserve corrupt state for diagnosis rather than initializing over it; restart reconciliation is not permission to discard evidence.

See [monitoring](Monitoring.md), [deployment](Deployment.md) and [security](Security-and-Policy.md).
