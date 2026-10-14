# Bounded authority

## Purpose

Security decisions combine authenticated caller identity, explicit device identity, effective capabilities and operation-specific preconditions. A prompt, route or command regex is not authority.

## Enforcement path

Authentication runs at the gateway. Optional OAuth introspection validates audience, plane, expiry and scopes. Identity-bound MCP sessions prevent another caller from adopting a transport session. Screenshot forwarding checks authentication at the incoming hop before using remote credentials.

`Policy.lease()` in `packages/policy/src/policy.js` provides fresh request budgets without silently adding capabilities. Workload policy can only tighten background authority. Device registry checks reject ineligible explicit routes, while the destination gateway remains another authorization boundary.

Workspace writes add finite ownership, Git fingerprints and content checks. Child processes receive allowlisted environments plus explicitly permitted overlays. Audit/evidence schemas reject raw secret fields.

## Boundaries not yet proven by code alone

`packages/policy/src/linux.js` does not install kernel sandboxing. External agent adapters use automatic approval modes. Shared bearer forwarding is implemented; keypair enrollment and signed action leases are proposed in ADR-0017. A local audit chain is tamper-evident only within the verification and checkpoint trust assumptions.

Policy has 11 source files and 8 external tests, with additional gateway and file tests exercising the boundary. This is a file-count view, not a security assurance score or bus-factor estimate.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/gateway/src/oauth.mjs` | Introspection and scope validation |
| `packages/gateway/src/forward-auth-adapter.mjs` | Authenticate before remote forwarding |
| `packages/policy/src/policy.js` | Capability/budget authority |
| `packages/policy/src/workload.js` | Background demotion |
| `packages/policy/src/linux.js` | Explicit sandbox implementation limit |

See the [security model](../security.md) and [policy package](../packages/policy.md).
