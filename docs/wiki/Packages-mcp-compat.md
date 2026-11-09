# MCP compatibility

## Purpose

This package contains retained donor-derived compatibility code and a separate first-party stdio facade. These are different entry paths and should not be confused.

## Two surfaces

The TypeScript server at `packages/mcp-compat/src/server.ts` preserves selected Desktop Commander tool behavior after telemetry, hosted remote and headless extras were removed. Its protocol adapter connects writes and process results to first-party contracts.

The installed `commander-stdio` entry point at `packages/mcp-compat/bin/commander-stdio.mjs` is new first-party code. It forwards JSON-line MCP requests to an existing HTTP gateway through `HttpMcpClient` in `packages/mcp-compat/src/loopback-client.mjs`. It does not start a daemon or expose the donor tool catalog.

The facade limits an input message to 1 MiB and queued messages to 32. It retains transport sessions, bounds responses and sanitizes remote error output. Client reconnect is not ownership transfer of device jobs.

## Search and compatibility

`packages/mcp-compat/src/search-core.js` is a transitional Node search kernel. Native selection and fail-closed errors must remain distinct from an unconfigured fallback. See [snapshots and search](Feature-Snapshots-and-Search.md).

## Modification

Preserve upstream notices when changing derived files. Add golden behavior tests for retained compatibility and gateway/stdio parity tests for the first-party facade. Do not reinstall removed vendor services to solve a compatibility failure.

See [migration](Migration.md), [jobs](Packages-jobs.md) and [transport](Feature-Transport.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/mcp-compat/bin/commander-stdio.mjs` | First-party stdio facade |
| `packages/mcp-compat/src/loopback-client.mjs` | Bounded HTTP MCP client |
| `packages/mcp-compat/src/server.ts` | Retained donor tool server |
| `packages/mcp-compat/src/protocol-adapter.js` | First-party structured result seam |
| `packages/mcp-compat/src/search-core.js` | Transitional Node search |

## Scope and history

38 source files, including 35 TypeScript files across this retained package scope. Its `package.json` no longer declares runtime dependencies; the stdio facade and protocol adapter are first-party JavaScript. Tests are distributed across golden, protocol, files, jobs and deploy directories, so a same-name file ratio would mislead. See [measurement limits](By-the-Numbers.md).
