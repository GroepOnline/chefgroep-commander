# Targets

## Purpose

Targets normalizes optional provider provisioning and capacity-aware placement. Explicit existing-device routing remains separate from provisioning a new sandbox.

## Provisioning

`TargetFabric` in `packages/targets/src/fabric.js` registers providers, normalizes prepare requests and returns frozen target metadata. `SandboxProvider` in `packages/targets/src/provider.js` defines the lifecycle seam; `DaytonaSandboxProvider` in `packages/targets/src/daytona.js` implements the first provider.

Returned target IDs use an ephemeral provider/id namespace. Destroy requires `disposable: true`; a named box must not be treated as expendable. Workspace Git access is governed through injected repository policy and short-lived workload grants. Native bootstrap verifies an immutable artifact reference before provisioning.

## Placement

`PlacementResolver` in `packages/targets/src/placement.js` supports explicit-device and requirements modes. It checks ready state, fresh capabilities, requested operating system/resources/isolation and effective capabilities. Capacity is reserved through `TargetLeaseTable` in `packages/targets/src/placement-lease.js`. Warm pools are disabled by default.

The placement library is not a reason to silently reroute an explicit machine.run request. The gateway currently exposes target.prepare when a fabric is configured; do not infer an additional placement MCP tool.

## Profiles and modification

Profiles include agent-minimal, agent-code, ci, infra, browser and full in `packages/targets/src/profiles.js`. The browser profile is disposable, TTL-bounded and provider-resource-shaped; it cannot claim caller-enforced CPU/memory overrides on the provider's default snapshot.

See [target provisioning](../features/target-provisioning.md) and [dependencies](../reference/dependencies.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/targets/src/fabric.js` | Provider-neutral lifecycle dispatch |
| `packages/targets/src/daytona.js` | Daytona implementation |
| `packages/targets/src/runtime.js` | SDK and endpoint configuration |
| `packages/targets/src/placement.js` | Eligibility and target selection |
| `packages/targets/src/grants.js` | Repository-scoped credential broker |
| `packages/targets/src/artifacts.js` | Immutable bootstrap verification |

## Scope and history

11 source files and 7 external target test files; file ratio 0.64. See [measurement limits](../by-the-numbers.md).
