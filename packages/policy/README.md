# `@chefgroep/commander-policy`

Authorization is identity + capabilities + isolation (ADR-0003). `blockedCommands` is a UX hint only.

## Classes

| Class       | Default             | Network                              | Secrets                  | `fs.read:/`                                                         |
| ----------- | ------------------- | ------------------------------------ | ------------------------ | ------------------------------------------------------------------- |
| `sandboxed` | MCP / ChatGPT       | `network.egress:none`                | none                     | denied                                                              |
| `trusted`   | explicit host-admin | `network.egress:restricted` optional | `secrets.use:*` optional | only with `fs.read:/` **and** `allowedDirectories` containing `'/'` |

Empty `allowedDirectories` is fail-closed. `'/'` is not donor world-open.

## Workloads

Authorization is principal + **workload** + capabilities + isolation. Workload kind is a typed identity (`interactive` | `background`), not a boolean. The same human `principal.id` may hold distinct provenance: interactive chat vs background memory/continuity.

| Kind          | Default class cap | Budgets / rate limits                         |
| ------------- | ----------------- | --------------------------------------------- |
| `interactive` | may be `trusted`  | caller-configured; unbounded (`Infinity`/`null`) allowed |
| `background`  | `sandboxed`       | finite envelope; never inherits unbounded interactive quotas |

`Policy.lease({ principal, workload })` carries workload onto the request lease. Background leases demote trusted-only grants (secrets, services, screen, world-open fs, `process.exec:trusted`) and replace unbounded quotas with the background envelope.

### Omitted vs unknown

- **Omitted `workload`** (legacy `lease()` / existing tests): defaults to `interactive` so current interactive callers keep their budgets. This is backward compatibility, not CHE-191 metadata.
- **Caller cannot distinguish kinds**: `requireWorkload: true` without a kind, `kind: 'unknown'`, a workload object with no kind, or `distinguished: false`. Those fail-safe to `background` with the stricter envelope. They do not silently upgrade to interactive.
- Background identity is sticky: a later `lease({ workload: { kind: 'interactive' } })` does not upgrade it.

Quota-consuming allow/deny decisions append an in-process `quotaLedger` record: principal, workload kind, feature/workload id, action, decision, timestamp. No secret values, env dumps, or terminal text. This is not Brain/ChefShare and not audit FTS.

## Wiring

`FileEngine` and `JobSupervisor` take a `policy`. Missing policy defaults to sandboxed so existing local tests still run `process.exec:sandboxed` with an allowlisted child env.

Trusted `screen.capture` consumes `rateLimits.screenPerMinute` (alias `capturePerMinute`) and live `budgets.captureFiles` / `captureBytes`. The gateway CLI default is 12 captures/min (`COMMANDER_SCREEN_PER_MINUTE`), 32 live files and 256 MiB.

## Device registry

`DeviceRegistry` separates host health from route-adapter health for explicit device routing. The current remote route adapter is `commander-http`: a healthy host whose Commander HTTP adapter is offline or has invalid credentials is not eligible for forwarding. Inventory contains routing facts only (`device_id`, lifecycle, host health, capabilities and adapter observations); placement-only fields such as roles, priorities and allowed roots are rejected because `machine.run` still requires an explicit `device_id` and Commander does not silently select a host. Gateway inventory can be supplied with `COMMANDER_DEVICE_INVENTORY` JSON or `COMMANDER_DEVICE_INVENTORY_FILE`; setting both is rejected. Rejections expose a bounded eligibility reason such as `adapter_offline` or `missing_capability` without exposing capability payloads.
