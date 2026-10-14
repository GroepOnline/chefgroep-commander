# Target provisioning

## Purpose

Provisioning creates separate sandbox compute behind a provider-neutral contract. It does not redirect explicit requests for an existing device or turn the provider into the repository's merge runner.

## Prepare flow

```mermaid
graph LR
    C[Prepare request] --> V[Normalize and reject raw credentials]
    V --> F[TargetFabric]
    F --> P[Daytona provider]
    P --> W[Workspace and optional bootstrap]
    W --> R[Normalized target and evidence]
    P -->|partial failure| X[Disposable cleanup or named preservation]
```

`packages/targets/src/provider.js` normalizes profile, name, TTL, workspace and opaque references. Gateway exposure requires `COMMANDER_DAYTONA_TARGETS=1`; otherwise the target.prepare tool is absent.

The SDK is exact-pinned in `package.json`. `packages/targets/src/runtime.js` limits API destinations to approved HTTPS hosts and disables provider telemetry. Private Git materialization requires an injected repository policy and a short-lived grant broker. `packages/targets/src/artifacts.js` validates native bootstrap SHA/digest/provenance before provider work. An unwired resolver is a failure, not permission to fetch mutable source.

## Placement is separate

`packages/targets/src/placement.js` selects eligible targets in explicit or requirements mode and acquires capacity leases. Fresh capability evidence and ready state are required. Warm pools are off by default. The existence of this library does not add a placement tool to the current gateway catalog.

The target package has 11 source and 7 external test files.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/targets/src/fabric.js` | Lifecycle dispatch |
| `packages/targets/src/runtime.js` | SDK and endpoint policy |
| `packages/targets/src/daytona.js` | Provider workflow |
| `packages/targets/src/placement.js` | Placement eligibility |
| `packages/targets/src/placement-lease.js` | Capacity reservations |

See [targets](../packages/targets.md), [configuration](../reference/configuration.md) and [security](../security.md).
