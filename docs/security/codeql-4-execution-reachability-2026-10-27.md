# Commander CodeQL #4: process-execution reachability (2026-10-27)

**Baseline:** `main` commit `85b1f063678292561186aed6d4b165cf83ffb2e2`. Related: [issue #229](https://github.com/GroepOnline/chefgroep-commander/issues/229), [CodeQL #4](https://github.com/GroepOnline/chefgroep-commander/security/code-scanning/4), plus #3/#31. On 2026-10-27 GitHub reported **25 open alerts: 1 critical, 19 high, 5 medium**. These counts are a dated snapshot, not a rolling metric.

## Finding: reachable authorized execution, unresolved isolation boundary

CodeQL tracks request data from `packages/gateway/src/server.mjs:462` (HTTP body) into the `spawn()` sink at `packages/jobs/src/supervisor.js:207-213`. The sink **is reachable** through `tools/call` / `machine.run`, but the presence of a user-provided string does not by itself demonstrate an unauthorized shell injection: Commander deliberately exposes command execution to authenticated/capability-authorized callers.

Trace on the baseline commit:

1. `server.mjs:458-473` bounds and reads the HTTP body; `:2152-2175` parses JSON and enforces OAuth operation scopes. `oauth.mjs:291-320` requires both `commander:read` and `commander:execute` for OAuth `machine.run`. Anonymous MCP is restricted to unauthenticated loopback (`server.mjs:146-155`); a remote bind requires an authentication mechanism (`:161-174`). Static bearer grants a shared service identity, **not** a per-user OAuth identity (`:778-788`, `:2054-2068`).
2. `server.mjs:1039-1042` leases `taskPolicy` with the authenticated principal, rather than taking a principal from tool arguments. The default `Policy.forMcp()` grants `process.exec:sandboxed` but **not** `process.shell` (`:811-826`, `policy.js:117-131`). The request body cannot add capabilities through its own `principal`, `capabilities`, or `policy` properties.
3. `server.mjs:1789-1846` validates the typed `executable`/`argv` or shell `command` form. Shell strings require `requestPolicy.assertShell()` and an allowed working directory; both Node and native runner paths prepare the same request policy (`:1848-1874`). `supervisor.js:192-213` checks device/session affinity, `assertShell()` when no executable is supplied, `assertExec()`, and seals the child environment before spawning. The `spawn()` options do not set `shell: true`; typed `argv` is passed literally.
4. `policy.js:232-264` defines independent `process.exec` and `process.shell` checks. The default sandboxed class is **not a kernel sandbox**; `tests/policy/linux-isolation.test.mjs` explicitly verifies that the JavaScript isolation apply path does nothing by default. [ADR-0003](../adr/ADR-0003-capability-security-not-regex.md) records Linux OS isolation as separate hardening work, not a delivered guarantee.

## Reproducible controlled probes (Node 24, baseline commit)

A temporary, loopback-only `createGateway()` was started with `cwd` and `allowedDirectories` pointing to a new temporary directory. All commands used synthetic outputs and a specially created canary file, with no secrets or network calls:

| Probe | Observed result | Interpretation |
| --- | --- | --- |
| `execution_mode=shell`, `command='printf unauthorized'`, default policy | `POLICY_DENIED` | Shell-string gating holds |
| `execution_mode=exec`, executable `/bin/sh`, argv `['-c', 'printf typed-shell-allowed']`, default policy | `typed-shell-allowed` | **Explicit shell executable is permitted under `process.exec`**, even without `process.shell` |
| Typed `node -e` reads a purpose-created file outside `allowedDirectories` | `SUCCEEDED` | `allowedDirectories` is not OS-enforced for child processes |

Baseline targeted Node tests: `node --test tests/jobs/shell-capability.test.mjs tests/gateway/typed-exec.test.mjs tests/policy/linux-isolation.test.mjs` = **11 passed / 0 failed**.

## Security conclusion and stop conditions

**Do not dismiss #4 as a false positive.** The expected authenticated shell-string route is capability-checked, and typed argv is not automatically interpolated by Node. However, an admitted `process.exec` caller can intentionally launch a shell interpreter or other code interpreter and access the child process's OS permissions. Consequently, the current controls **do not prove filesystem or network isolation** and cannot establish that untrusted code is safely sandboxed.

A shell-name regex/blocklist would not address interpreter wrappers or OS-level file access (see ADR-0003). Correct remediation requires an explicit operator decision on whether `process.exec:sandboxed` is allowed to grant arbitrary host-level code execution and, if not, a real isolation boundary with enforced file/network limits and regression tests. Do not silently restrict approved typed execution or broaden any principal's grants. CodeQL #4, #3 and #31 must remain open pending a separately reviewed decision and provider recheck. No alert dismissal, merge or production deployment is authorized by this evidence note.

## Regression coverage added

`tests/gateway/codeql-4-boundary.test.mjs` checks three fail-closed entrypoint properties: forged principal/capabilities cannot grant a shell string; `process.shell` without `process.exec` cannot launch a child; and a configured bearer rejects anonymous execution while authenticated typed `argv` continues to work. Existing tests cover typed argv literalness and authorized shell execution. These tests **do not** assert that the unresolved OS-isolation gap is fixed.
