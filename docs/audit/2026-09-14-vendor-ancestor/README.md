# Vendor ancestor preservation, 2026-09-14

The disposable experiment demonstrated preservation of a Herdr server and five
live shells after an explicit client detach followed by removal of its vendor
launch ancestor. Removing the ancestor without that preparation lost one shell.
The successful path does not yet make the actual Jan/AWS vendor runtimes safe to
retire. Other live workloads still have stdio socket peers in the vendor MCP
process, with no demonstrated preservation or accepted quiescent checkpoint.

This follows the [earlier recovery audit](../2026-09-14-vendor-recovery-gate.md).
It narrows the blocker from uncertain ancestry to observed ownership and
transport boundaries. The investigation issued no operator signal, restart,
detach or reconfiguration to production processes. Existing automatic service
restarts are recorded below. M4 remains open and `docs/FOUNDATION.md` remains parked.

## Source and release identity

Repository main at the start of this investigation was
`ea5937411a31acd4b84278b0825fdad6f9362985`. The read-only fleet collector was run
from audit PR #101 head `9c0cb139fc0c32ca7e8e3d5cfd2164115eb177b6`; the collector
and probe are unchanged from that main. Runtime implementation review also used
the preceding audit head `ca8cb4d998a89ebeb5ba14b6302090d464271aac`, whose runtime
files are identical. These are tooling/source observations, not deployed heads.

The published v0.2.3 source remains
`2a1f05861e34a6b692ada9803fd4d93a0d207406`, artifact SHA-256
`7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213`, and native
binary SHA-256
`56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084`.
No release was rebuilt or deployed here. The earlier executed
[v0.2.3 rollback evidence](../2026-09-14-v0.2.3-canary-and-rollback.md) remains
separate from the previous-release pointer observed today.

## Live ownership and preservation

Read-only privileged qualification at 20:20–20:23 UTC recorded executable and
package identity, PID/start ticks, PPID, PGID/SID, cgroup, descriptor types and
UNIX socket peers. It did not read process environments, terminal contents,
credentials or process memory. The [manifest](manifest.json) binds the retained
sanitized receipts and the experiment's executed helper bytes.

Jan's root vendor 0.2.48 chain is `2645270 → 2645489 → script 32077 → runuser
32084 → Herdr client 32086 → Herdr server 32087`. The server has its own SID and
PGID, no controlling terminal, `/dev/null` on descriptors 0–2, five PTY masters
for indices 16–20, and its own API/client sockets. Shells `32104`, `36829`,
`36849`, `36887` and `48761` belong to that server. Ancestry alone does not make
the vendor their live owner.

The [Jan socket edges](jan-stdio-edges.json) and
[AWS socket edges](aws-stdio-edges.json), refreshed at 20:37 UTC, establish a
different fact. Other live processes have stdio sockets whose peer endpoint is
held by vendor MCP PID `2645489` on Jan or `1084895` on AWS. Jan includes Python,
cloudflared, shell/wrapper and Node/Copilot processes. AWS includes shell and
Git/HTTP work. The records contain 30 descriptor links to 11 Jan peer PIDs,
including the Herdr launch wrapper, and 11 links to five AWS peer PIDs.
Descendants can inherit an endpoint; link counts are not distinct job counts.
These are actual transport edges. They do not establish that every process dies
on peer loss, that any workload is idle, or that its userspace output buffers
can be recovered.

The [post-experiment preservation check](preservation.json) found unchanged
PID/start, parent/group/session, executable and cgroup identities for all 25
selected existing Jan processes and all nine selected AWS processes. Jan's
Herdr server retained the same five PTY-master descriptors. The two original
Jan named-service PIDs had exited; fresh qualification found that service
active with main PID `4012458` under its existing `Restart=always` policy.
No service action was issued. This check proves process/resource identity
preservation, not comparison of valuable shell memory.

## Controlled ancestor-loss experiment

The experiment used Jan's exact installed vendor 0.2.48 and Herdr 0.8.6 binaries.
The [reproduction helper](disposable-ancestor.py) differs from the retained
executed helper only in Python statement formatting. Their parsed syntax trees
are identical; both byte hashes and that equivalence are recorded in the manifest.

The experiment created a fresh network namespace containing only
loopback, a private HOME/XDG/config/workspace and fresh sockets. It created five
fish shells and synthetic volatile markers, whose values were written to
private observation files before and after each transition. Vendor MCP stdio
started the same `script -qefc` → `runuser` → Herdr client/server shape, including
the observed `stty rows 52 cols 190` geometry. Separate Herdr CLI clients and a
new TUI exercised reconnect. No existing Herdr socket was addressed.

| Experiment                                                    | Observed result                                                                                                                                                                                                                                                  | Limit                                                                                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [Unprepared removal](disposable-unprepared.json), 20:27 UTC   | SIGTERM to only the disposable vendor PID; one focused fish exited and a later pane operation returned `pane_not_found`. Server and four shells survived until cleanup.                                                                                          | Does not prove every descendant dies. EOF/EOT through the launch wrapper is a hypothesis, not an established cause. |
| [Detach first](disposable-detach.json), 20:34:08–20:34:17 UTC | Installed default prefix Ctrl-A followed by Q detached the test client. SIGTERM to only the test vendor PID preserved server identity, all five PTY masters, all five shell identities and markers. A fresh TUI handshake and API clients worked without vendor. | The old vendor MCP connection ended; preservation does not preserve that access path.                               |

The negative run's [sanitized lifecycle events](disposable-unprepared-lifecycle.json)
place the first pane exit before the separate test-server cleanup. The wrapper
had already exited in the successful run. Its absence was verified;
it was not signalled. Cleanup used only registered descendants of the new test
process, rechecked by start ticks, and left zero owned processes. Both failed
and successful receipts are retained separately. The negative receipt precedes
the final helper's hash assertions and receipt-label correction; its original
executed-helper digest is retained rather than falsely assigned the final hash.

Reproduction is intentionally narrow. The test uses private default configuration,
an isolated network namespace and a test subreaper for cleanup. It does not
include the production vendor remote wrapper/registered client, non-Herdr live
siblings or their protocol buffers. The filesystem is not namespace-isolated.
The live Herdr client's loaded detach binding has not been exercised. Therefore
the result supports a detached Herdr owner surviving this ancestor loss, not
lossless removal of the actual whole vendor runtime or a cgroup-wide stop.

To reproduce on an authorized Jan canary, inspect the pinned paths and hashes,
then supply the helper on stdin to `sudo -n unshare --net -- python3 -
--detach-first`. Omitting `--detach-first` is the negative experiment. Never
replace the helper's private sockets or newly registered process identities
with existing sessions. The helper is operational evidence, not a deployment
hook or an automatic CI job.

## Fleet and acceptance disposition

The unchanged collector completed at 20:37:53 UTC and exited 2. The
[fleet report](fleet-inventory.json) and [raw probe fields](fleet-probes.json)
separate installed source/artifact identity, running startup identity, native
digest, configured/reported device ID, service state and health. Both hosts are
healthy, on the desired published tuple, and retain v0.2.2 source
`54c9d9f2ea5e8712b870408b8634ba9b240c74f9` as rollback target. Each has exactly
one inventory reason, `vendor_desktop_commander_still_running`. Canary promotion
is blocked; batch/fleet entry is denied. This is not release drift.

The [retirement eligibility record](retirement-eligibility.json) denies actual
retirement. The remaining technical condition is a demonstrated preservation
path or an explicitly accepted quiescent checkpoint for each live vendor
transport workload, followed by the complete CHE-199 vendor-off acceptance.
There is no new approval-token requirement.

Review of the installed vendor 0.2.48 source found no admission-only switch that
rejects new work while preserving existing MCP transport and output buffers.
Remote graceful shutdown closes those transports. The tool-list filter is not
an admission check and `blockedCommands` is not a lifecycle/security boundary.
No production admission control was activated. A controlled drain requires
clients to cease submitting new vendor work while existing owners remain alive,
and evidence of completion or an accepted checkpoint for each remaining workload.
This audit does not infer completion from sleeping processes.

Linear CHE-199 and CHE-200 were corrected from Done to In Progress at 20:32 UTC
and re-read at 20:36 UTC. Their written acceptance remains unchanged. CHE-196
remains Todo and CHE-197 Done. CHE-199 still requires the declared ChatGPT and
local-client paths, vendor-off contract actions, restart/reconnect, actual
rollback and post-rollback smoke. None of that vendor-off acceptance was run
here. Healthy HTTP/stdio side-by-side evidence cannot replace the ChatGPT client
test. CHE-200 inventory is valid observation but final retirement/convergence
acceptance remains open. No broader fleet rollout or M5 reconciliation occurred.

## Longer-term runtime implication

Native Commander owns `Child`, stdin/stdout/stderr and output rings inside its
supervisor. The durable ledger stores identity/PID/PGID/state, not reattachable
handles. `reconcile_native_orphans` kills native-owned orphan groups and marks
jobs/tasks lost with `native_owner_restart_not_reattachable`. This satisfies the
deterministic no-ghost-running recovery boundary; it is unchanged.

If first-party interactive work must eventually survive control-plane restart,
a separate durable runner would need to own the child/PTY and output journal,
with authenticated reconnect handles. PID/pidfd access or duplication of one
PTY descriptor does not recreate userspace buffers or vendor protocol state.
That design is outside this M4 investigation and is not an additional cutover
gate. Current retirement should use proven preservation or controlled drain.
