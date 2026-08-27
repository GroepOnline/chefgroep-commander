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

## Immutable artifact path

Fleet migration must prefer the content-addressed runtime artifact over copying a working tree. `scripts/build-release-artifact.sh` produces a deterministic tarball plus SHA-256 for an exact Git commit. `deploy/linux/install-artifact.sh` verifies both the outer checksum and the internal file manifest, stages without cutover by default, and requires explicit `--activate` before `current` moves.

Portable config/durable state migration is documented in [`MIGRATION.md`](MIGRATION.md). Device identity is never cloned implicitly to another host.
