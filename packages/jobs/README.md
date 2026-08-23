# `@chefgroep/commander-jobs`

Device-local session and job supervisor for ChefGroep Commander (CHE-164).

This is the Node bootstrap of the PTY/job core that `commanderd` will own. No `node-pty`. Spawn uses `child_process` plus a process group (`detached: true` on POSIX). Do not compile native addons on laptop `joep`.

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

Session cwd/overlay may be written to an isolated dir (`COMMANDER_JOBS_DIR`). Live jobs are in-memory: they die with the process. The store refuses `~/.claude-server-commander` and `~/.desktop-commander-device`.

## Runtime

Zero npm dependencies. Node `>=22.13`. Tests import by relative path.
