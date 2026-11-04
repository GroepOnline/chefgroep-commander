# Ingress registry

## Purpose

The ingress package loads optional adapter configuration and reports adapter status. Its absence must not stop core gateway health.

## Boundary

`packages/ingress/src/registry.mjs` is the generic configuration entry point. Status and configuration errors live in separate small modules. The registry does not own execution state, provider placement or the gateway's authorization decisions.

The current concrete optional adapter is [OpenAI tunnel](ingress-openai-tunnel.md). Direct HTTP and stdio remain valid paths. Cloudflare/Tailscale integration is documented and scripted elsewhere; it is not another execution engine hidden in this registry.

## Modification

A new ingress must terminate on the existing gateway request contract, keep credentials isolated and expose health separately from Commander runtime health. Preserve disabled-adapter behavior and avoid making provider reachability a startup prerequisite.

See [transport](../features/transport.md) and [deployment](../deployment.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/ingress/src/registry.mjs` | Adapter configuration loading |
| `packages/ingress/src/status.mjs` | Bounded adapter status |
| `packages/ingress/src/errors.mjs` | Configuration errors |
| `tests/ingress/registry.test.mjs` | Registry behavior |

## Scope and history

3 source files. The 8-file ingress test-tree scope is shared with the tunnel adapter; it is not independent coverage for each package. See [measurement limits](../by-the-numbers.md).
