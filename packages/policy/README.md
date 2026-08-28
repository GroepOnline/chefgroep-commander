# `@chefgroep/commander-policy`

Authorization is identity + capabilities + isolation (ADR-0003). `blockedCommands` is a UX hint only.

## Classes

| Class | Default | Network | Secrets | `fs.read:/` |
| --- | --- | --- | --- | --- |
| `sandboxed` | MCP / ChatGPT | `network.egress:none` | none | denied |
| `trusted` | explicit host-admin | `network.egress:restricted` optional | `secrets.use:*` optional | only with `fs.read:/` **and** `allowedDirectories` containing `'/'` |

Empty `allowedDirectories` is fail-closed. `'/'` is not donor world-open.

## Wiring

`FileEngine` and `JobSupervisor` take a `policy`. Missing policy defaults to sandboxed so existing local tests still run `process.exec:sandboxed` with an allowlisted child env.

Trusted `screen.capture` consumes `rateLimits.screenPerMinute` (alias `capturePerMinute`) and live `budgets.captureFiles` / `captureBytes`. The gateway CLI default is 12 captures/min (`COMMANDER_SCREEN_PER_MINUTE`), 32 live files and 256 MiB.
