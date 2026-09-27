# Commander verification map

This directory is the maintained source for verifying user-facing Commander
behavior over the loopback Streamable HTTP gateway. Read this index before
driving, then use the matching feature file.

## Baseline preconditions

- Prefer an isolated gateway (`drive-mcp.mjs --isolated`) for any mutation.
- Shared Cloud gateway is `http://127.0.0.1:18791` and must stay up.
- Doctor: `drive-mcp.mjs --isolated --feature healthz` then `npm run doctor:cloud-agent`.
- Native binary: `target/release/commanderd` (Cloud install).
- Never drive a non-loopback host.
- Do not kill processes by name.

## Driving conventions

- Start from this baseline unless a feature file says otherwise.
- Commands below are literal.
- JSON-RPC `initialize` before `tools/list` or `tools/call`.
- Protocol truth is `structuredContent`.
- Record the feature ID on every artifact.

## Proof and skip reporting

- Capture the request kind and the resulting JSON (status + payload fields).
- Mutation proof includes `job_id` and a second read (`healthz` still healthy).
- If a path needs a display (`machine.screenshot`) and none exists, report
  skip with the unmet precondition. Do not call that verified via `healthz`.

## Feature entry contract

Each feature file: H1, one paragraph, then exactly four H2s in order:
`Sub-features`, `How to get to it (user POV)`, `Driving it with drive-mcp`,
`Gotchas`.

## Features

- [Doctor and healthz](./healthz.md) — instance worth driving.
- [MCP session](./mcp-session.md) — initialize + tools/list.
- [machine.run](./machine-run.md) — one bounded command, isolated.
- [machine.screenshot](./screenshot.md) — capture hop; skip without display/auth.
