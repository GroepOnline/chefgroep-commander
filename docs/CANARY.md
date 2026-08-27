# First-party Commander canary

The canary must run next to the existing Desktop Commander service. It must not stop, restart, reconfigure, or reuse the vendor service.

## Install

From a clean checkout of the reviewed commit:

```bash
bash deploy/linux/install-user-service.sh --start
bash deploy/linux/doctor.sh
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
2. `/healthz` is green for the first-party service.
3. Streamable HTTP initialize + tools/list works.
4. `machine.run` and `machine.task` pass policy/evidence tests.
5. Restart returns the same configured service and no live job is mis-routed.
6. Rollback is proven before any client switches from the vendor runtime.

## Rollback

Stop only the first-party unit:

```bash
systemctl --user disable --now chefgroep-commander.service
```

To roll back a first-party release, repoint `~/.local/share/chefgroep-commander/current` to the previous reviewed release and restart `chefgroep-commander.service`. The vendor Desktop Commander service is not part of this rollback procedure.

## OpenAI Secure MCP Tunnel adapter (optional)

The OpenAI ingress adapter is **not** part of Commander health. Canary gates above must pass with the adapter absent or disabled. `commanderd` has no OpenAI dependency.

A later runtime lane may install a separate user unit (name TBD, example `chefgroep-commander-openai-ingress.service`) that supervises the pinned `tunnel-client-runtime` against loopback `commander-gateway`. That unit is optional.

### Disable only this adapter

Do **not** stop `chefgroep-commander.service` or `commanderd` to turn OpenAI ingress off.

If the optional unit exists:

```bash
systemctl --user disable --now chefgroep-commander-openai-ingress.service
```

Otherwise unset adapter env (`CONTROL_PLANE_API_KEY`, `CONTROL_PLANE_TUNNEL_ID`, any `COMMANDER_INGRESS_OPENAI=1` flag) and stop only the `tunnel-client-runtime` process. Confirm:

1. `curl -fsS http://127.0.0.1:18791/healthz` still succeeds;
2. Streamable HTTP `initialize` + `tools/list` on loopback still works;
3. no `tunnel-client` child remains;
4. vendor Desktop Commander is still untouched.

Rolling back this adapter does not roll back Cloudflare, Tailscale, or the first-party Commander release. ChatGPT should be switched to another documented ingress (Cloudflare or direct HTTP) or disconnected from that tunnel id.

Do not treat a failed OpenAI poll (`/readyz` 503, stale `commands_poll_last_successful_timestamp_seconds`) as a Commander outage.

## Immutable artifact path

Fleet migration must prefer the content-addressed runtime artifact over copying a working tree. `scripts/build-release-artifact.sh` produces a deterministic tarball plus SHA-256 for an exact Git commit. `deploy/linux/install-artifact.sh` verifies both the outer checksum and the internal file manifest, stages without cutover by default, and requires explicit `--activate` before `current` moves.

Portable config/durable state migration is documented in [`MIGRATION.md`](MIGRATION.md). Device identity is never cloned implicitly to another host.
