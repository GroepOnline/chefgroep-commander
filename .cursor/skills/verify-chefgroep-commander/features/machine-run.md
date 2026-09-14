# machine.run

machine.run is one bounded command on a device: wait for exit, return
structured stdout/stderr/exit_code/job_id. It is not an agent loop.

## Sub-features

- `run-isolated` executes `printf` on an isolated native gateway.
- `run-identity` echoes the requested `device_id` and `session_id`.
- `run-job` allocates a `job_*` id.

## How to get to it (user POV)

- MCP `tools/call` name `machine.run` after initialize.
- Always pass `device_id`. Shared Cloud id is `dev-cloud-$(hostname)`.

## Driving it with drive-mcp

Preconditions:

- Isolated helper (`--isolated`) unless the user explicitly asked to mutate
  the shared gateway (`--allow-shared-mutation`).
- `target/release/commanderd` executable.

- **Isolated run.** Run
  `node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --isolated --feature machine-run --out artifacts/machine-run.json`.
  `structuredContent.status` is `exited`, `exit_code` is `0`, `stdout` is
  `verify-ok`.
- **Identity.** Same artifact: `device_id` is `verify-isolated`, `session_id`
  is `verify-isolated-session`, and `job_id` matches `^job_[0-9a-f]{32}$`.
- **Health after.** Isolated helper records a post-run `/healthz` still
  `healthy` in the same artifact.
- **Proof.** Keep the JSON. Do not copy stdout into Linear or audit FTS if it
  ever contains secrets (this recipe uses a fixed `printf`).

## Gotchas

- Shared `~/.commander/jobs` is the Cloud gateway ledger. Isolated proof
  must use a temp `persistDir`. Shared `--allow-shared-mutation` uses
  `verify-shared-session`, but the completed `job_*` remains in that ledger;
  use isolated proof when persistent shared state is not acceptable.
- `npm test -- tests/gateway/foo.test.mjs` still runs the full root glob.
  Feature proof is this helper, not the unit suite.
- Do not scrape PID out of `content[0].text`.
