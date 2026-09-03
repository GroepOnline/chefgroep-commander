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

The later authorized runtime collector must bind non-null runtime identity/fingerprints, both declared client paths, every contract action, vendor-off state, rollback execution, and post-rollback smoke. Until that collector exists and runs, this preflight remains red by design.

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

## Canary gates

1. Vendor Desktop Commander remains running and unchanged.
2. `/healthz` reports runtime state explicitly; compatibility fallback is `degraded`, not silently green-as-native.
3. `doctor.sh --require-native` passes with native execution + persistence and no unacknowledged lost runtime records.
4. Streamable HTTP initialize + tools/list works.
5. `machine.run` and `machine.task` pass policy/evidence tests.
6. Restart returns the same configured service and no live job is mis-routed.
7. Rollback is proven before any client switches from the vendor runtime.

## Rollback

Stop only the first-party unit:

```bash
systemctl --user disable --now chefgroep-commander.service
```

To roll back a first-party release, repoint `~/.local/share/chefgroep-commander/current` to the previous reviewed release and restart `chefgroep-commander.service`. The vendor Desktop Commander service is not part of this rollback procedure.

## OpenAI Secure MCP Tunnel adapter (optional)

The OpenAI ingress adapter is **not** part of Commander health. Canary gates above must pass with the adapter absent or disabled. `commanderd` has no OpenAI dependency.

A later runtime lane may install the separate user unit `chefgroep-commander-ingress-openai.service` that supervises the pinned `tunnel-client-runtime` against loopback `commander-gateway`. That unit is optional.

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
