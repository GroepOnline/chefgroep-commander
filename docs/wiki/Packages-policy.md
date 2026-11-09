# Policy

## Purpose

Policy resolves principals, capability classes, workload limits, secret grants and route eligibility. It is the authorization layer, not proof of an operating-system sandbox.

## Authority and budgets

`Policy` in `packages/policy/src/policy.js` provides sandboxed, trusted and MCP compositions. Its request lease resets step/time consumption while sharing quota and rate accounting. It must not reconstruct grants in a way that adds authority a parent lacked.

`packages/policy/src/workload.js` distinguishes interactive and background work. Background is capped at sandboxed class, 12 executions/minute, 24 writes/minute, a 30-second wall budget and 8 steps; capture budgets are zero. Omitted legacy workload identity remains interactive unless the caller requires a fail-safe workload.

`SecretBroker` in `packages/policy/src/secrets.js` scopes secret use; environment construction still requires an allowlist. `DeviceRegistry` in `packages/policy/src/device-registry.js` separately gates lifecycle, host health, adapter health and credentials before forwarding.

## Limits of enforcement

`packages/policy/src/linux.js` only detects namespace/cgroup/seccomp/Landlock signals. Even with its opt-in flag it reports that the JavaScript path does not enable a kernel sandbox. Command denylist matching in `packages/policy/src/ux-blocked.js` is a UX guard.

## Modification

Test capability demotion, lease inheritance and shared quotas when changing defaults. Never equate a policy label with isolation. See [security](Security-and-Policy.md), [security feature](Security-and-Policy.md) and [configuration](Reference-Configuration.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/policy/src/policy.js` | Principal and capability checks |
| `packages/policy/src/workload.js` | Workload limits and demotion |
| `packages/policy/src/device-registry.js` | Route eligibility |
| `packages/policy/src/secrets.js` | Secret grants and redaction |
| `packages/policy/src/linux.js` | Isolation detection, not enforcement |

## Scope and history

11 source files and 8 external policy test files; file ratio 0.73. See [measurement limits](By-the-Numbers.md).
