# First-party Commander canary

The canary must run next to the existing Desktop Commander service. It must not stop, restart, reconfigure, or reuse the vendor service.

## Machine-readable gate

Repository Outcome A produces a fail-closed preflight artifact without mutating vendor:

```bash
node scripts/canary-parity.mjs \
  --release-sha <40hex-main-or-squash> \
  --artifact-digest <64hex> \
  --rollback-sha <40hex> \
  --rollback-digest <64hex> \
  --out docs/audit/canary-parity-latest.json
```

The artifact schema is `docs/canary-parity.schema.json`. Missing identities, missing behavioral evidence, `--stop-vendor`, or a non-loopback `COMMANDER_HOST` fail closed. Identity-only preflight can never emit `result: pass`; this is not a live CHE-199 vendor-off run.

The later authorized vendor-off collector must bind non-null runtime identity/fingerprints, both declared client paths, every contract action, vendor-off state, rollback execution, and post-rollback smoke. The side-by-side collector below does not complete those gates; this identity-only preflight remains red by design.

### Side-by-side runtime collection

`scripts/canary-runtime-collector.mjs` is the executable, non-vendor-mutating
side-by-side probe. It talks only to a loopback Streamable HTTP endpoint and an
explicit absolute stdio launcher, executes the declared contract actions, and
emits `pass` only when every action completed. Runtime config and capability
inputs are stored as SHA-256 fingerprints; their raw values are not written to
the artifact.

The HTTP probe deadline covers both response headers and the complete JSON
body. Redirects are rejected so the validated loopback endpoint cannot forward
the probe elsewhere. Failed responses cannot install a session identity.
The stdio client drains diagnostics without retaining their contents and rejects
pending and future calls immediately after a pipe failure, process exit, or
explicit close.


```bash
node scripts/canary-runtime-collector.mjs \
  --release-sha <40hex> --artifact-digest <64hex> \
  --native-digest <64hex> --activated-path <absolute-release-path> \
  --rollback-sha <40hex> --rollback-digest <64hex> \
  --device-id <device-id> --runtime-config <canonical-non-secret-config> \
  --policy-capabilities <canonical-policy-summary> \
  --workspace <dedicated-canary-workspace> --probe-file <tracked-probe-file> \
  --probe-needle <known-text> --http-url http://127.0.0.1:18791/mcp \
  --task-agent codex --task-timeout-ms 60000 \
  --out <evidence.json>
```

The stdio executable is shipped at
`<activated-path>/packages/mcp-compat/bin/commander-stdio.mjs` in both source
and native artifacts. The collector resolves that exact executable automatically;
an explicit `--stdio-command` must resolve to the same release-owned path. It
records its real path, SHA-256 and package version in `collector.stdio_launcher`.
Before either client path runs, the collector also reads the activated release's
`release-manifest.json` and requires its product/schema and `git_sha` to match the
declared `--release-sha`; a caller-supplied SHA cannot relabel another installed
release. No generated shell wrapper, package installation, donor service or
TypeScript build is needed. Node must satisfy the release's Node requirement.

This is a first-party **Commander gateway stdio facade**: it exposes the gateway's
`machine.*` catalog over newline JSON-RPC, not the source-only donor-compatible
TypeScript tool catalog. It forwards only to the existing loopback gateway and
does not start a daemon. The collector sets `COMMANDER_MCP_URL` for it and, when
present, passes `COMMANDER_MCP_TOKEN` for the gateway Authorization header. Tokens
are never command-line arguments or evidence fields. Both client paths target the
same configured device; neither is proof of a public ChatGPT connector session.

Task deadline defaults to 60 seconds; `--task-timeout-ms` accepts integers from
1000 through 300000. Each task's transport deadline is that value plus five
seconds, so a successful real 13–16 second task is not cut off by a ten-second
transport timer. The timeout is recorded in `collector.task_timeout_ms`; both
clients must observe `status: done` and exact trimmed stdout `canary-task-ok`.
Other probes remain bounded separately. These budgets never override the
gateway's capabilities, rate limits or task policy.

The probe executes each behavioral action through **both** HTTP and stdio,
sequentially. Runtime manifest `canary-runtime/v3` records each path's observations
in `client_results`. The compatible `contract_actions` summary is conservative:
an action passes only when both paths passed; a failure wins over a skipped path,
and otherwise any unexecuted path keeps the action skipped. A successful HTTP
probe cannot stand in for skipped stdio work. Both transports initialize and list
tools before workspace mutations; after a failure, later probes remain skipped
while cleanup of an already-owned probe/lease is still attempted.
It snapshots, patches, reads, searches, and restores only the declared
workspace probe file. Use a dedicated canary workspace. It reconnects the MCP
session but does not restart a service. Consequently its
`vendor_service_state` remains `unknown`: this artifact proves executable
side-by-side behavior, not the separately authorized vendor-off, service
restart, rollback, or post-rollback phases in U6.

`--task-agent` accepts only `codex`, `cursor`, or `cline`; it defaults to
`codex`. The selected agent binary must already be installed and permitted on
the canary. The collector never substitutes a shell command for `machine.task`.

## Install

From a clean checkout of the reviewed commit:

```bash
bash deploy/linux/install-user-service.sh --start
bash deploy/linux/doctor.sh
# Production cutover gate (requires CHE-215 native artifact activation):
bash deploy/linux/doctor.sh --require-native
```

Defaults:

- unit: `chefgroep-commander.service`
- bind: `127.0.0.1:18791`
- MCP: `/mcp`
- health: `/healthz`
- config: `~/.config/chefgroep-commander/env`
- versioned releases: `~/.local/share/chefgroep-commander/releases/<sha>`

## System-unit ARM64 canary

`install-artifact.sh`, `rollback.sh`, and `doctor.sh` target a **user** unit. A host that already runs `chefgroep-commander.service` from `/etc/systemd/system` is a different install. On that host `systemctl --user` does not see the running process, `--start` would try to bind `127.0.0.1:18791` a second time, and `--activate` refuses to replace a directory `current` (the live source tree is not a release symlink and has no `release-manifest.json`, so `rollback.sh` cannot restore it).

Observed on `bc-scan-arm` (Ubuntu 24.04 aarch64, glibc 2.39, Node 22 with `node:sqlite` FTS5): the system unit runs as `ubuntu`, `WorkingDirectory` is `~/.local/share/chefgroep-commander/current` (a directory), `EnvironmentFile` is `~/.config/chefgroep-commander/env`, and `ExecStart` is that user's Node plus a relative `packages/gateway/src/cli.mjs`. Health is loopback `:18791/healthz`. Leave the system unit file in place. Do not install the shipped user unit over it: that file has no `User=` and uses `WantedBy=default.target`.

Do not stop or edit `desktop-commander-remote.service`, Brain, Qdrant, Postgres, Kater, or the MCP bridge. Do not print env values. `Linger=yes` is already set for `ubuntu`; it does not make the system unit a user unit.

`install-artifact.sh` prints `service_scope`, `current_kind`, `activate_allowed`, and `user_start_allowed` after artifact verification. Scope `system` skips the user unit file. `--activate` fails while `current` is a directory. `--start` and `--restart` fail while a system unit owns the name. `rollback.sh --restart` and `rollback.sh --to=vendor --apply` fail the same way. `doctor.sh` reports `service_scope=system` from the system manager.

An already configured `COMMANDER_DEVICE_ID` is kept when it is a single durable token (`dev_…` or a hostname token). `--apply` must not mint a new id over the live one.

Once a release tarball contains `aarch64-unknown-linux-gnu` `bin/commanderd` (cross-build lands with the fleet-convergence work; `--verify-target` there is dry-run only):

1. Copy the tarball and `.sha256` sidecar to the host. As `ubuntu`, dry-run and stop if scope, kind, or target is wrong. No approval yet:

```bash
bash deploy/linux/install-artifact.sh \
  --artifact=RELEASE.tar.gz --sha256=SHA256 --expected-sha=GIT_SHA --require-native
```

Expect `service_scope=system`, `current_kind=directory`, `activate_allowed=no`, `user_start_allowed=no`, and `native_target=aarch64-unknown-linux-gnu`.

2. Stage only. This writes `releases/<sha>` and does not switch `current`, start a unit, or write a user unit:

```bash
bash deploy/linux/install-artifact.sh \
  --artifact=RELEASE.tar.gz --sha256=SHA256 --expected-sha=GIT_SHA --require-native --apply
```

3. **Approval.** Stop the system unit. Do not disable it, and do not touch any other unit:

```bash
sudo systemctl stop chefgroep-commander.service
```

4. As `ubuntu`, preserve the directory tree, then copy the env file beside itself (`env.pre-native-canary`) without printing it. Preserve refuses while the service is active and refuses to overwrite `preserved-source`:

```bash
bash deploy/linux/preserve-directory-current.sh
bash deploy/linux/preserve-directory-current.sh --apply
cp -a ~/.config/chefgroep-commander/env ~/.config/chefgroep-commander/env.pre-native-canary
```

5. Activate the staged release. Do not pass `--start` or `--restart`:

```bash
bash deploy/linux/install-artifact.sh \
  --artifact=RELEASE.tar.gz --sha256=SHA256 --expected-sha=GIT_SHA \
  --require-native --apply --activate
```

`current` becomes a symlink. The env file gains `COMMANDER_COMMANDERD_BIN` pointed at `current/bin/commanderd`. The system unit's relative `cli.mjs` path still matches.

6. **Approval.** Start the same system unit, then read only `status`, `release`, and `runtime.native` from `/healthz`:

```bash
sudo systemctl start chefgroep-commander.service
bash deploy/linux/doctor.sh --require-native
systemctl is-active desktop-commander-remote.service
```

7. Rollback of this first cut is the preserved directory, not `rollback.sh --to=previous` (that tree has no release manifest). **Approval** to stop and start again:

```bash
sudo systemctl stop chefgroep-commander.service
rm -f ~/.local/share/chefgroep-commander/current
mv ~/.local/share/chefgroep-commander/preserved-source ~/.local/share/chefgroep-commander/current
cp -a ~/.config/chefgroep-commander/env.pre-native-canary ~/.config/chefgroep-commander/env
sudo systemctl start chefgroep-commander.service
```

After `current` is a symlink to a manifest release, a later release rollback is `rollback.sh --to=previous --apply` **without** `--restart`, then the same approved `sudo systemctl restart chefgroep-commander.service`. `--restart` on this scope fails closed on purpose.

## Canary gates

1. Vendor Desktop Commander remains running and unchanged.
2. `/healthz` reports runtime state explicitly; compatibility fallback is `degraded`, not silently green-as-native.
3. `doctor.sh --require-native` passes with native execution + persistence and no unacknowledged lost runtime records.
4. Streamable HTTP initialize + tools/list works.
5. `machine.run` and `machine.task` pass policy/evidence tests.
6. Restart returns the same configured service and no live job is mis-routed.
7. Rollback is proven before any client switches from the vendor runtime.

## Rollback

A system-unit host follows [System-unit ARM64 canary](#system-unit-arm64-canary). `systemctl --user` does not control that unit.

Stop only the first-party user unit:

```bash
systemctl --user disable --now chefgroep-commander.service
```

To roll back a first-party release, repoint `~/.local/share/chefgroep-commander/current` to the previous reviewed release and restart `chefgroep-commander.service`. The vendor Desktop Commander service is not part of this rollback procedure.

## OpenAI Secure MCP Tunnel adapter (optional)

The OpenAI ingress adapter is **not** part of Commander health. Canary gates above must pass with the adapter absent or disabled. `commanderd` has no OpenAI dependency.

`deploy/linux/install-openai-ingress.sh --apply` installs the separate optional
user unit `chefgroep-commander-ingress-openai.service`, a dedicated ingress
config and the verified pinned `tunnel-client-runtime` against loopback
`commander-gateway`. It does not enable or start either service. Tunnel
creation, restricted secret-file population, service activation and ChatGPT Web
app attachment remain explicit fleet/operator actions.

### Disable only this adapter

Do **not** stop `chefgroep-commander.service` or `commanderd` to turn OpenAI ingress off.

If the optional unit exists:

```bash
systemctl --user disable --now chefgroep-commander-ingress-openai.service
```

Otherwise unset adapter env (`CONTROL_PLANE_API_KEY`, `CONTROL_PLANE_TUNNEL_ID`, any `COMMANDER_INGRESS_OPENAI=1` flag) and stop only the `tunnel-client-runtime` process. Confirm:

1. `curl -fsS http://127.0.0.1:18791/healthz | node -e 'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{const j=JSON.parse(d);if(j.ok!==true)process.exit(1);});'` still succeeds;
2. Streamable HTTP `initialize` + `tools/list` on loopback still works;
3. no `tunnel-client` child remains;
4. vendor Desktop Commander is still untouched.

Rolling back this adapter does not roll back Cloudflare, Tailscale, or the first-party Commander release. ChatGPT should be switched to another documented ingress (Cloudflare or direct HTTP) or disconnected from that tunnel id.

Do not treat a failed OpenAI poll (`/readyz` 503, stale `commands_poll_last_successful_timestamp_seconds`) as a Commander outage.

## Immutable artifact path

Fleet migration must prefer the platform-native content-addressed runtime artifact over copying a working tree. `scripts/build-native-release-artifact.sh` builds `commanderd` from the exact Git commit on an approved Rust runner, then packages `bin/commanderd` with target triple, binary SHA-256 and toolchain metadata. `deploy/linux/install-artifact.sh --require-native` verifies outer checksum, internal manifest, binary digest and host target before staging. Activation moves `current` atomically and points `COMMANDER_COMMANDERD_BIN` through `current/bin/commanderd`, so native-to-native rollback follows the release symlink deterministically. The source-only builder remains a development/compatibility artifact, not the production cutover artifact.

Portable config/durable state migration is documented in [`MIGRATION.md`](MIGRATION.md). Device identity is never cloned implicitly to another host.
