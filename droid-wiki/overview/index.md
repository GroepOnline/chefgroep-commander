# ChefGroep Commander

Commander is a first-party execution substrate for agents and operators. It exposes one device-addressed interface for commands, jobs, workspaces and optional provisioned targets. MCP is a client-facing transport; it is not the execution engine.

## Reading this wiki

Start with [architecture](architecture.md), then [getting started](getting-started.md). Use [features](../features/index.md) to find a workflow and [packages](../packages/index.md) to locate its implementation. [Development](../development/index.md) collects setup, validation and debugging guidance.

This is a source snapshot dated **2026-09-24**, generated from branch `add-release-workflow`, commit `603dc02ef0e2f53e3afc0c7ba91624359d8c4887`. The product version in `package.json` is **0.2.4**. It is not a statement that this commit is deployed, released or approved.

## Product boundaries

`README.md` and `docs/ARCHITECTURE.md` separate the gateway, device runtime, providers, ingress adapters and product integrations. Existing devices remain explicitly addressed. Daytona provisions separate compute; it does not sandbox an existing fleet host. Commander does not contain a required model or model router.

The current implementation mixes first-party JavaScript ESM with a Rust runtime and retained TypeScript compatibility code. `vendor/upstream-desktop-commander/` is the pinned Desktop Commander 0.2.47 behavioral donor, not an installed runtime dependency. Copied code retains its MIT provenance in `THIRD_PARTY.md` and `LICENSES/DesktopCommanderMCP-MIT.txt`.

## What to distinguish

- **Source:** code and exact-commit CI checks.
- **Artifact:** immutable release bytes, manifest and checksums.
- **Runtime:** the process actually loaded on a device.
- **Retirement:** separately evidenced safety of stopping vendor workloads.

`docs/MIGRATION.md` and `docs/ROADMAP.md` keep these separate. Historical canary records do not prove the present fleet state. This wiki did not run services, build native binaries or query live fleet hosts.

See [deployment](../deployment.md), [security](../security.md), [history](../lore.md) and the [statistics methodology](../by-the-numbers.md).
