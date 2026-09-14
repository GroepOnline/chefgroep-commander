# Logical vendor workloads and first checkpoint, 2026-09-14

The fresh inventory contains nine logical executions, not 41 jobs derived from
stdio descriptor links. One AWS Git execution has now been safely checkpointed
and cancelled. All seven remaining non-Herdr executions have an explicit
decision to retain them, with a release condition for each. Their safe retirement
remains unresolved. The Herdr detach
strategy remains available for the later cutover, but has not been applied to
production. Vendor retirement, CHE-199/CHE-200 closure and M5 remain blocked.

This follows recovery audit [#101](https://github.com/GroepOnline/chefgroep-commander/pull/101),
merged at `a565d102b58b07692aa09db0279b4fd8603eaf24`, and the separate ancestor
audit [#102](https://github.com/GroepOnline/chefgroep-commander/pull/102), merged
at `323981092ae3cb31fd3b0152f0137d0b648262a9` from reviewed head
`8a75c60a256358c7762b8795fc9067772c85b1fe`. It does not rewrite
either audit's historical observations. No release bytes or runtime source changed.

## Logical grouping and disposition

The [machine-readable inventory](retirement-workloads.json) records host/boot
identity, root PID/start ticks, descendants, PGID/SID, executable, cgroup and
stdio socket endpoints. Wrappers and children sharing an execution remain one
record. The shared vendor PGID is not used as a job boundary. Activity metadata
does not translate sleeping or a blocked read into quiescence.

Initial qualified observations were at 21:23–21:25 UTC. Additional read-only
classification used narrowly projected command semantics, file metadata and
loopback metrics. No environments, terminal transcripts, credentials or process
memory were dumped. Raw sanitized receipts remain in the local evidence bundle
indexed by the [manifest](manifest.json); private Git objects and parent command
bytes remain on AWS and are not committed.

| Host/root     | Function established                                                                                       | Disposition at this observation                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Jan / 32077   | Herdr wrapper/client/server and five shells                                                                | Preserve; detach-first strategy proven only by the earlier disposable test. Live binding qualification remains.                             |
| Jan / 61478   | Python HTTP origin on loopback 8085, `GroepOnline/design-system`, branch `feat/interaction-primitives-jan` | Explicitly protected by the operator while current use is unknown. Preserve origin and URL.                                                 |
| Jan / 61818   | Cloudflare Quick Tunnel to that preview                                                                    | One healthy tunnel connection; current assigned hostname is not proven reproducible after restart. Retain until callers can finish or move. |
| Jan / 1207886 | `runuser`/shell bootstrap fetching from `chatgpt.com`, child waiting on a terminal                         | Retained until supported completion or safe abandonment. Installation phase and idempotence are unknown.                                    |
| Jan / 2810710 | Plain bash reading vendor socket stdin                                                                     | Retained until completion or a checkpoint covers required shell state and client continuation. Purpose remains unknown.                     |
| Jan / 3575664 | Diagnostic shell with `grep` reading inherited stdin                                                       | Retained until its producer completes and required results are delivered, or those results are explicitly no longer needed.                 |
| Jan / 3670721 | Node plus Copilot Cloud CLI, `--cloud --experimental`                                                      | One agent execution, retained until client completion or a proven Copilot export/resume checkpoint.                                         |
| AWS / 2416470 | Python GitHub workflow diagnostic using API reads, regex analysis and stdout                               | Retained while historical API values and report delivery remain unproven. A new scan does not resume the old observation.                   |
| AWS / 3774735 | Git HTTPS push of a clean local branch                                                                     | **Checkpointed and cancelled**, with local objects and complete command intent retained. Remote push still pending.                         |

The Quick Tunnel is a design-system preview, not an established Commander
ingress or named infrastructure connector. Its [receipt](cloudflared-continuity.json)
records HTTP 200 from the local metadata/metrics endpoints, one tunnel connection
and zero reported request errors. The hostname is fingerprinted. This does not
identify every caller or authorize replacing its public URL.

The [preview protection decision](preview-protection-decision.json),
[four Jan decisions](jan-disposition-decision.json) and
[AWS scanner decision](aws-scanner-disposition.json) make this a finite exception
list. Zero groups lack a disposition decision, but seven still lack a proven
safe retirement. These are distinct counters. Retaining an exception does not
prove vendor independence, make unknown application state known, or permit
vendor-off. No group was labelled disposable merely because it was sleeping.

The AWS Python executable is marked `(deleted)` by Linux. Its program source is
not missing: the parent command still contains the heredoc. CPU activity is
observed. A complex regex is a possible cause, not a sampled execution location.
At 21:57:46 UTC, a [private recipe checkpoint](aws-scanner-checkpoint.json)
saved the exact parent argv, parsed Python source and 22 fixed inputs on AWS.
Only hashes and verification metadata are committed. It does not capture old
API responses, Python memory, stdout or report delivery, so this execution stays
retained.

## Executed Git checkpoint

At 21:40 UTC the control-plane SSH path created a private checkpoint for clean
branch `docs/fix-orchestration-flow-visual`, commit
`936b34506e3e863a6dff55aff5764bcb2193e66d`. The [checkpoint receipt](aws-git-checkpoint.json)
binds the 54,267,406-byte Git bundle, complete parent invocation and process
identities. Git verified the bundle and a separate bare restore reproduced the
same branch/commit. No remote write was attempted. The earlier remote-ref probe
returned 404, so remote completion remains unknown rather than assumed absent.

The normal first-party service correctly rejected `sudo` because of
`NoNewPrivileges`. That hardening was retained. The authorized control plane
read the root-owned repository and created the checkpoint instead. An initially
root-owned checkpoint parent directory prevented the ordinary service user
from reading it; only that newly created task directory's ownership was fixed.
The failed receipts remain in the manifest separately from the successful
[unprivileged Commander verification](aws-git-checkpoint-first-party-verified.json).
That `machine.run` verified the bundle digest and restored HEAD using the
published v0.2.3 runtime, without vendor execution.

A disposable process test proved that qualified parent/child cancellation
preserves a sibling in the same process group. The first test reported
`ChildProcessError: no child processes`; prior parent reaping is a possible
cause, not a sampled fact. Its failure is retained. The
[corrected test](qualified-cancellation-disposable-v2.json) reaped its owned
processes, verified the sibling identity and completed cleanup.

At 21:44:48 UTC the [cancellation](aws-git-cancellation.json) rechecked the
bundle, first-party receipt, branch/HEAD, clean tree, four PID/start/parent
identities and absence of unexpected descendants. PID descriptors addressed
only the qualified processes. The parent shell was stopped first so trailing
commands could not run; its complete invocation is retained for resumption.
Three Git children then received TERM. All four original processes disappeared.
No process-group, session, cgroup, service or vendor-owner signal was used.

This is `checkpointed_local_work_remote_push_pending`, not a successful push.
The remaining work can be reconciled from the durable checkpoint without the
old vendor stdio transport. No generic process adoption or recovery architecture
was introduced.

The [additional native reconstruction test](aws-checkpoint-cancel-reconstruct-v2.json)
at 22:01–22:02 UTC verified the restored bundle and HEAD before cancelling a
new disposable job. A fresh MCP client read the same cancelled job; an independent
new job restored the same checkpoint successfully. The cancelled PID and its
process group were absent and both private test directories were removed.
This proves reconstruction plus client reconnect, not continued native process
execution across a daemon restart. The earlier v1 attempt did not require the
restore-complete marker before cancellation and is retained as limited evidence.

## Herdr remains its own session owner

The [native restart-separation proof](jan-disposable-native-herdr-reconnect-v2.json)
used the installed v0.2.3 binary and five disposable fish shells on Jan. Herdr
was owned by the test controller outside Commander. A short `machine.run` client
called its explicit private socket, with output reduced to a fixed confirmation.
The first disposable gateway was closed and its exact native supervisor identity
was observed absent. A new gateway created a different native supervisor and
reconnected to the same Herdr server. All five shell identities and synthetic
volatile markers survived, with five PTY masters throughout.

Both native supervisors and the external test server were removed during
cleanup. The release source and native binary hash were verified; the artifact
digest in the receipt links the established fleet baseline and was not freshly
rehashed by this test. The earlier local Node-compat and initial native receipts
remain separate from the stronger v2 evidence.

This proves that short Commander clients can reconnect to an independent Herdr
owner after an isolated native supervisor restart. It does not adopt PTYs,
make native jobs reattachable, preserve state after a Herdr-server restart,
exercise an abrupt crash or restart either production service. The five valuable
Jan shells were never addressed by these tests. Their live detach binding and
client path still require qualification before the eventual production cutover.

## Preservation, drain and remaining gate

The [post-disposition receipt](post-disposition-preservation.json) at
21:45:40–21:45:42 UTC preserves the other selected PID/start/parent/group/session,
executable and cgroup identities. Jan retains the same Herdr server, five PTY
masters and five shells. The AWS diagnostic remains present. The four Git
processes are absent. No new logical execution under the frozen vendor owners
was observed. Named 0.2.47 service self-restarts are recorded separately from
logical workloads; the extra root-owned 0.2.48 launchers also remain present.

The current operator/worker campaign ceased intentional new vendor work at
21:21:48 UTC. This is a scoped instruction boundary, not a vendor admission
switch or proof that unknown consumers cannot submit work. Source routing
corrections are being delivered separately in
[chefgroep-skills #72](https://github.com/GroepOnline/chefgroep-skills/pull/72).
Loaded clients and their transports were not reloaded. Source, distribution
and actual client adoption remain separate evidence.

The [final fleet report](fleet-inventory.json) observes both hosts healthy on
published source `2a1f05861e34a6b692ada9803fd4d93a0d207406`, artifact
`7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213` and the
previous v0.2.2 rollback target. Installed and running identities are checked
separately. Vendor presence is still the only collector blocking reason.

The [latest preservation receipt](closure-preservation.json) at 22:04 UTC
reverified 21 protected Jan identities and four AWS identities. Jan's five
PTY-master descriptors and both preview processes were unchanged. The original
four Git PIDs remain absent, and neither frozen vendor owner gained descendants.
Named vendor service PID changes are reported separately; no campaign service
action was issued. The fresh fleet report still observes two healthy hosts on
the desired identity with vendor present, `converged: false` and promotion blocked.

`unresolved_non_herdr_vendor_transport_groups` is **7**, so actual Herdr detach
and vendor removal are not eligible. No vendor-off acceptance or new rollback
drill was executed. CHE-199 still requires the complete contract through actual
ChatGPT plus a local agent with vendor off, restart/reconnect, executed rollback
and post-rollback smoke. CHE-200 final convergence follows that acceptance.
CHE-200 remained In Progress at the fresh 21:52 UTC read. CHE-199 had returned
to Done at 21:32:46 UTC despite its unmet acceptance. It was corrected to In
Progress at 21:54:18 UTC. The status change coincided with linking a partial
source PR; the integration actor/rule was not established. Neither issue status
nor an audit merge is operational acceptance. `docs/FOUNDATION.md` and M5 remain
parked.
