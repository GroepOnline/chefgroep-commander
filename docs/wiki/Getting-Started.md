# Getting started

Use this checkout for editing and focused Node verification. Native builds and container work belong on the approved fleet/CI lanes, not the operator laptop.

## Prerequisites

- Node **22.22.1 or newer**, with `node:sqlite` FTS5. `package.json` owns this minimum; older package-local engine declarations do not override it.
- Git and npm. The compatibility tests also require a Node build with TypeScript support, checked by `scripts/local-verify.mjs`.
- On approved native runners only: Rust **1.98.0**, rustfmt and Clippy from `rust-toolchain.toml`.

Work from the repository root, not the nested `repo` path. Source, sibling worktrees and installed XDG state have separate ownership in `docs/WORKSPACE.md`.

## Install and check

```sh
cd /home/joep/Code/GroepOnline/chefgroep-commander
HUSKY=0 npm ci --ignore-scripts --no-audit --no-fund
node scripts/local-verify.mjs --check
npm run lint
npm run verify:local -- tests/protocol/address.test.mjs
```

The install form matches CI and suppresses install hooks. Repository hooks are described in [tooling](Development-Tooling.md). These commands are instructions, not tests run during wiki generation.

The full Node gate is:

```sh
COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test
```

On the declared native runner, also run `cargo test --workspace --locked`. Consult `.github/workflows/ci.yml` before selecting a runner.

## Running Commander

`packages/gateway/src/cli.mjs` is the source gateway entry point. Installed deployments use the immutable-artifact procedure in `docs/MIGRATION.md`, not an ad hoc source service. The CLI defaults to loopback port **18791**; an optional `COMMANDER_FLEET_HOST` remote listener requires configured authentication. Never start a competing instance or stop the existing shared gateway by name.

Configure an explicit device identity, allowed directories, private authentication files, persistence and a verified native binary as appropriate. See [configuration](Reference-Configuration.md). An unauthenticated loopback test instance is not a production deployment.

For an already configured gateway, the stdio facade is `node packages/mcp-compat/bin/commander-stdio.mjs`, with `COMMANDER_MCP_URL` pointing to its MCP endpoint. The facade does not launch a service.

## First checks

Read the JSON body of `/healthz`, not only HTTP status. Initialize MCP without a session header, retain the returned `Mcp-Session-Id`, then use `tools/list`. Follow [API](API.md) for request framing and [debugging](Development-Debugging.md) for degraded runtime states.
