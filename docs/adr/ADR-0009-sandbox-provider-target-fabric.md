# ADR-0009 — Provider-neutral ephemeral targets

Status: Accepted for M5 foundation
Date: 2026-08-27
Linear: CHE-190, parent CHE-188

## Context

Commander must address persistent fleet devices and on-demand sandboxes through one target model without exposing provider credentials or provider-specific API calls to callers. M4 is landed on `main`; this M5 slice remains isolated from fleet daemons, production deploys, and GitHub merge authority.

Daytona is the first managed sandbox provider. ChefGroep's own provider follows the same contract. Local self-hosted GitHub runners remain deterministic CI and merge-gate authority; Daytona is execution/staging capacity, not a runner-label replacement.

## Decision

Add `@chefgroep/commander-targets` with a small provider-neutral core and an exact-pinned Daytona runtime dependency:

- `TargetFabric.prepare()` as the provider-neutral `target.prepare` primitive;
- a `SandboxProvider` lifecycle contract;
- named provisioning profiles (`agent-minimal`, `agent-code`, `ci`, `infra`, `browser`, `full`);
- a Daytona adapter shaped around the official SDK (`get`, `create`, sandbox lifecycle methods);
- raw provider-secret rejection before provider dispatch;
- provider references/evidence in results, never provider credentials;
- fail-closed destroy: only targets explicitly marked disposable may be deleted;
- idempotent partial-failure cleanup: disposable new targets are deleted, named targets are preserved and best-effort stopped;
- native Daytona filesystem workspace preparation for validated relative paths, without shell execution;
- bounded GroepOnline GitHub materialization via Daytona `git.clone`; private clones require one opaque short-lived grant reference and an injected service-side grant broker.
- immutable `commanderd` bootstrap from an opaque source-SHA + SHA-256 artifact reference. The service-side resolver must prove semver + provenance before any provider lookup; Daytona upload and a download-back digest check are fixed-path and shell-free.

The `ci` profile starts at 2 vCPU / 4 GiB / 8 GiB. Other profiles may intentionally leave resources provider-default until measured. Profile selection belongs to Commander placement, not callers speaking Daytona.

## Non-goals of this slice

- no implicit gateway/MCP exposure: `target.prepare` appears only when a `targetFabric` is explicitly injected;
- no fleet migration or daemon restart;
- no warm-pool activation;
- no secret injection implementation beyond opaque `secret_refs` contract;
- no production deploy;
- no change to GitHub merge-gate authority.

## Consequences

The provider SDK can change without changing callers. `@daytona/sdk` is exact-pinned at `0.207.0`; `createDaytonaTargetFabric()` reads credentials only from the Commander service environment, forces EU + HTTPS, and permits only the approved `app.daytona.io` API host by default. A self-hosted/private HTTPS endpoint requires an explicit comma-separated hostname allowlist in `COMMANDER_DAYTONA_APPROVED_API_HOSTS`; the aliases `COMMANDER_DAYTONA_APPROVED_HOSTS`, `DAYTONA_API_ALLOWED_HOSTS`, and `DAYTONA_ALLOWED_API_HOSTS` are accepted for deployment compatibility, but arbitrary HTTPS URLs are rejected before SDK loading. SDK telemetry is disabled by configuration (`otelEnabled: false`) and the runtime additionally fails closed if `DAYTONA_OTEL_ENABLED=true` or `DAYTONA_EXPERIMENTAL_OTEL_ENABLED=true` is set in the service environment, because the SDK reads them independently of our config. The client is injected into `DaytonaSandboxProvider`. The gateway exposes `target.prepare` only when that fabric is explicitly configured; CLI composition requires `COMMANDER_DAYTONA_TARGETS=1`. Tests use a fake SDK-compatible client plus an import check for the pinned official module.

Sandbox creation passes `language: 'python'` explicitly so the runtime does not depend on an SDK default; `commanderd` is invoked through `process.exec` and never through the language toolbox. `autoStopInterval` is capped at 60 minutes of inactivity for cost control; `autoDeleteInterval: -1` keeps named boxes off the auto-delete path so a re-prepare can reuse them. Disposable targets additionally call `setTtl(request.ttl_minutes)` so their lifetime is explicit.

Workload grants follow a fail-closed revoke path: `CommandWorkloadGrantBroker` invokes ChefFactory `company-control-github-grant` without a shell, never holds a token outside the lease map, drops the lease before the synchronous helper revoke (so retry surfaces a fresh error rather than a stale "unknown lease"), and tracks tokens whose revoke failed in an in-memory orphan set. `sweepOrphans()` is the supported retry hook for transient helper failures; callers that own a long-lived broker instance must schedule it before process exit.

A live read-only composition probe on 2026-08-27 resolved `chef-ci-burst` through the official SDK as `stopped` without lifecycle mutation. The grant seam has a concrete local broker path: `CommandWorkloadGrantBroker` invokes ChefFactory `company-control-github-grant` without a shell. Public GroepOnline repositories may clone directly; private clones fail closed unless that helper is explicitly configured. A lease must expire within 15 minutes, is used only as `git.clone` credentials, and is always released; Commander never calls Daytona `dangerouslyAuthenticate` or persists clone credentials. Existing repositories are reused only after origin and requested branch verification.

CHE-198 now emits the immutable Commander release artifact on `main`. Remaining CHE-190 work is the ChefGroep provider plus wiring that release output into the M5 artifact-resolver seam. The bootstrap transport and verification contract are implemented, but no M5 code invents the M4 manifest or activates an unverified artifact. The GitHub App issuer path is implemented but not deployed by this feature PR. CHE-192 owns placement/pool selection above this contract.
