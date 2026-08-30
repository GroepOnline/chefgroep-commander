# `@chefgroep/commander-jobs`

Device-local session and job supervisor for ChefGroep Commander (CHE-164).

This package is the provider-neutral Node compatibility/control seam around the native job core. When `COMMANDER_COMMANDERD_BIN` and durable state are configured, `commanderd` owns `machine.run` and `machine.task` child PID/process groups. The Node supervisor remains an explicit compatibility fallback. No `node-pty` or vendor Desktop Commander runtime is required.

## Identity

```text
<device_id>/<session_id>/<job_id>
```

- A session is bound to **one device** for its lifetime. It cannot be resumed on another `device_id`.
- A job is bound to one session/device. `job_id` is stable. `pid` / `pgid` are local attributes.
- PID-only lookup is allowed only inside the current device (and session, when given). A PID collision does not migrate a job onto a new process or device.

## Env

Child env is an **allowlist** plus an explicit overlay. Never `{...process.env}`. Protocol `Session` records `env_keys` (names only). Overlay **values** stay in this device-local store.

## Wait policies

`exit` · `regex` · `idle` · `timeout` — see `docs/protocol/v1.md`.

## Persistence

Session cwd/overlay and runtime ledgers may be written to an isolated dir (`COMMANDER_JOBS_DIR`). Native-owned jobs are reconciled fail-closed after daemon restart; compatibility Node jobs remain process-local. The store refuses `~/.claude-server-commander` and `~/.desktop-commander-device`.

## Runtime

Zero npm dependencies. Node `>=22.13`. Tests import by relative path.
