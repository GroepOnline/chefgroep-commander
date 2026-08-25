# CHE-166 capability policy evidence

Issue: [CHE-166](https://linear.app/chefgroepp/issue/CHE-166/commander-m2-capability-policy-secret-isolation-and-linux-execution)

Stacked on CHE-165 (`618fdb9`, draft PR https://github.com/GroepOnline/chefgroep-commander/pull/6). Does not replace live Desktop Commander. No Landlock/seccomp/cgroups enabled as a host service. Isolated HOME/tmp only. No Cloudflare/Tailscale (CHE-167). No Kater tool explosion.

## Security boundary

Authorization is **principal + capabilities + class**, not `blockedCommands` regex (ADR-0003).

| Class | Who | Network | Secrets | `fs.read:/` |
| --- | --- | --- | --- | --- |
| `sandboxed` | MCP / ChatGPT default | `network.egress:none` | none | denied |
| `trusted` | explicit host-admin | `network.egress:restricted` optional | `secrets.use:*` optional | only with `fs.read:/` **and** `allowedDirectories` containing `'/'` |

Empty `allowedDirectories` is fail-closed. `'/'` is not donor world-open.

`blockedCommands` remains a UX hint in mcp-compat. `JobSupervisor.spawnSync` never consults it.

## Threat-model matrix

| Threat | Control | Test |
| --- | --- | --- |
| Command-string bypass (`bash -c`, env, interpreter) | `process.exec:sandboxed` / `:trusted` on spawn, not argv regex | `tests/policy/blocked-commands-ux.test.mjs` |
| Empty allowlist world-open | empty `allowedDirectories` denies | existing files tests + `root-allowlist.test.mjs` |
| `'/'` donor world-open | `'/'` fail-closed unless trusted + `fs.read:/`/`fs.write:/` | `root-allowlist.test.mjs` |
| Service token leak into child | allowlisted env + strip ungranted secret keys | `secrets.test.mjs` (`CHEF_FAKE_SERVICE_TOKEN`) |
| Overlay sneak of `CHEF_FAKE_SERVICE_TOKEN` | `sealEnvSync` strips secret-shaped keys | `secrets.test.mjs` |
| Secret without capability | `secrets.use:name` + broker TTL | `secrets.test.mjs` |
| Unbounded spawn | rate limit + step budget | `budgets.test.mjs` |
| Unbounded wall time | `budgets.wallTimeMs` via `evaluateWait` `budgetMs` | `budgets.test.mjs` |
| Accidental host sandbox enable | detect-only; `tryApplyLinuxSandbox` default no-op | `linux-isolation.test.mjs` |

## Linux evaluation (not enabled)

| Mechanism | Evaluation | This slice |
| --- | --- | --- |
| User/pid/net/mnt namespaces | Detect `/proc/self/ns/*`. Useful later for sandboxed class. | detect + skip |
| seccomp | Detect `/proc/sys/kernel/seccomp` or `Seccomp:` in status. Filter profile TBD in commanderd. | detect + skip |
| Landlock | Detect `landlock` in LSM list. Path-scoped FS; pairs with capabilities. | detect + skip |
| cgroup v2 | Detect `/sys/fs/cgroup/cgroup.controllers` for CPU/memory budgets. | detect + skip |

`tryApplyLinuxSandbox()` never mutates host policy. `COMMANDER_LINUX_SANDBOX=1` still returns `applied: false` from this JS path.

## Wiring

- `packages/policy` — principal, classes, capabilities, broker, budgets, UX helper
- `packages/files` `FileEngine` — `assertAllowed` + `policy.assertFs` before write/edit/revert
- `packages/jobs` `JobSupervisor` — `assertExec` + `sealEnvSync` before spawn; `budgetMs` in `waitFor`/`evaluateWait`
- mcp-compat filesystem no longer treats `'/'` as allow-all

## Explicit remainder

CHE-167 gateway/Cloudflare/Tailscale. Kernel Landlock/seccomp **enforcement** in commanderd. No 30 Kater tools.
