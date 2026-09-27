# PR #135 security recovery

Base: `origin/main@9690c95c92d9440b966a0ff302b5ae995c923945`, rechecked unchanged
2026-09-27. Original PR head: `083bf3c2670b0ac32eca3154ef330e0abb38c296`.
Scope: [#136](https://github.com/GroepOnline/chefgroep-commander/issues/136), phase 1.

## Finding and repair

The original `local_action` accepted arbitrary program names after excluding six
basenames and shell punctuation. OAuth authenticated the caller but provided no
central execution policy or audit. A sandboxed regression asking for rejection
instead observed successful `printf` execution on the original implementation.

Local execution is now disabled. The compatibility tool retains OAuth plus both
read/execute scopes and returns a fixed disabled error even for an authorized
caller. Its schema contains no command/action fields. The subprocess runner,
loopback forwarding and extra port-8789 dev executor have been removed. Direct
module calls also reject regardless of their supplied identity. No subprocess,
command output, execution timeout or process cleanup path remains to exploit.
OAuth upstream deadlines and 16-KiB response limits remain tested; command-shaped
sleep/output requests are denied before execution. Inputs and upstream errors are
not reflected in responses. Array-only exact scope checks prevent substring grants.

Re-enabling requires a separately reviewed typed action contract through central
Commander policy, bounded supervision and audit. The fixed disabled response is
not an execution audit receipt or successful action.

## Review of the original 20 files

| Original changed files | Outcome |
| --- | --- |
| `packages/mcp-cloudflare/src/local-action.mjs` | Removed arbitrary execution and proxy; retained rejecting compatibility export |
| `packages/mcp-cloudflare/src/chef-auth.mjs` | Fail-closed configuration/JWT/introspection retained; exact array scopes |
| `packages/mcp-cloudflare/src/server.mjs` | OAuth and URL loopback restrictions retained; empty action schema; fixed denial |
| `packages/mcp-cloudflare/scripts/dev.mjs` | Removed extra HTTP executor and environment blocklist launcher |
| `packages/mcp-cloudflare/package.json`, `package.json` | Restored loopback-only Wrangler start; lint tracks surviving files |
| `packages/mcp-cloudflare/README.md`, `packages/ingress/README.md`, `docs/ARCHITECTURE.md`, `docs/CLOUD_AGENT.md` | Disabled capability documented consistently |
| `docs/audit/2026-09-17-local-preparation-baseline.md`, `docs/plans/2026-09-17-che-199-vendor-off-execution.md` | Historical claims separated from current admission; removed runnable stale target/service-stop instructions and fictitious evidence commands |
| `scripts/prove-mcp-cloudflare.mjs`, `tests/ingress/mcp-cloudflare-proof.test.mjs` | Static contract proof only; redirect, deadline and secret-field rejection retained |
| `tests/ingress/mcp-cloudflare.test.mjs` | Replaced execution success expectation with authenticated denial and negative token coverage |
| `docs/graph/agent-graph.{dot,html,json}`, `wiki/Agent-Graph.md`, `wiki/Code-Graph.md` | Reviewed generator relationships; regenerated from final source |

The local-only `droid/commander-cloudflare-131` difference does not supply missing
functionality: its request reconstruction omits explicit POST and its older proof
script lacks current redirect/deadline protection. Neither regression was imported.

## Verification and limits

The four focused ingress files (Cloudflare, proof, disabled action and auth) pass
41 tests with Node 22.22.1 in Bubblewrap: read-only source, clean environment,
private HOME/tmp and isolated PID/network namespaces. Only generated fixture keys
and fake tokens are used. Dependency installation used locked package-local
`npm ci --ignore-scripts`, separately from the network-isolated tests.

Root `npm run lint` passes. Git whitespace and source graph checks are required
before commit. The normal commit hook launches the entire ambient test suite;
this recovery uses explicit isolated checks and disables that hook for the commit.
This is not a waiver of mandatory CI or native gates: those remain unproven and
the PR remains draft. No trusted runner has been admitted or started. The attempted
additional agent review failed on quota; no independent approval is claimed.

No merge, release, public Worker deployment, canary or live service change occurred.
