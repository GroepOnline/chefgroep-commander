# ADR-0008 — Provider-neutral ephemeral targets

Status: Accepted for M5 foundation
Date: 2026-08-27
Linear: CHE-190, parent CHE-188

## Context

Commander must address persistent fleet devices and on-demand sandboxes through one target model without exposing provider credentials or provider-specific API calls to callers. M4 production cutover remains independent and higher priority; this M5 slice must not change fleet daemons, deploys, or merge authority.

Daytona is the first managed sandbox provider. ChefGroep's own provider follows the same contract. Local self-hosted GitHub runners remain deterministic CI and merge-gate authority; Daytona is execution/staging capacity, not a runner-label replacement.

## Decision

Add a dependency-free `@chefgroep/commander-targets` package with:

- `TargetFabric.prepare()` as the provider-neutral `target.prepare` primitive;
- a `SandboxProvider` lifecycle contract;
- named provisioning profiles (`agent-minimal`, `agent-code`, `ci`, `infra`, `browser`, `full`);
- a Daytona adapter shaped around the official SDK (`get`, `create`, sandbox lifecycle methods);
- raw provider-secret rejection before provider dispatch;
- provider references/evidence in results, never provider credentials;
- fail-closed destroy: only targets explicitly marked disposable may be deleted.

The `ci` profile starts at 2 vCPU / 4 GiB / 8 GiB. Other profiles may intentionally leave resources provider-default until measured. Profile selection belongs to Commander placement, not callers speaking Daytona.

## Non-goals of this slice

- no gateway/MCP exposure yet;
- no fleet migration or daemon restart;
- no warm-pool activation;
- no secret injection implementation beyond opaque `secret_refs` contract;
- no production deploy;
- no change to GitHub merge-gate authority.

## Consequences

The provider SDK can change without changing callers. Runtime composition can instantiate the official `@daytona/sdk` client and inject it into `DaytonaSandboxProvider`; tests use a fake SDK-compatible client and make no network calls.

A later CHE-190 slice wires `target.prepare` into the gateway/control API, adds workload-identity/secret grants, workspace preparation/Commander bootstrap, idempotent cleanup and the ChefGroep provider. CHE-192 owns placement/pool selection above this contract.
