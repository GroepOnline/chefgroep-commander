# Vendor recovery gate, 2026-09-14

The Jan/AWS v0.2.3 canary remains healthy. Vendor retirement and M5 remain
blocked because live workloads observed beneath vendor process trees have no
demonstrated preservation procedure for vendor removal. This investigation did not stop an installed service or an
existing session. It exercised disposable native jobs and a separate Herdr
server, then re-observed both hosts.

## Source, release and fleet evidence

At 17:38 UTC, GitHub main remained
`ea5937411a31acd4b84278b0825fdad6f9362985`, with completed successful CI,
immutable-artifact and CodeQL runs. The published v0.2.3 runtime deliberately
uses source `2a1f05861e34a6b692ada9803fd4d93a0d207406` and artifact digest
`7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213`.
The later main commit records tooling and evidence. This difference is not
runtime drift, and this investigation does not reopen release closure.

The unchanged repository fleet collector ran at 17:17 and again at
17:39:18–17:39:19 UTC. Both transports succeeded. Each inventory exited 2
because promotion was blocked. The [final fleet receipt](2026-09-14-vendor-recovery-fleet.json)
records two online, healthy native devices on the desired source and artifact
digest, with matching configured/reported device IDs. Installed manifests and
running gateway startup identities match separately. Both first-party units
are active/enabled and retain v0.2.2 source
`54c9d9f2ea5e8712b870408b8634ba9b240c74f9` as the previous release.

Both devices have exactly one collector blocking reason:
`vendor_desktop_commander_still_running`. Canary promotion is blocked;
batch/fleet entry is denied. Empty later rings prove no rollout. The earlier
[executed two-host rollback evidence](2026-09-14-v0.2.3-canary-and-rollback.md)
remains valid for the published release; a configured previous pointer in this
new observation is not a second rollback drill.

## Runtime ownership

A user-level process inspection was insufficient. Read-only `sudo -n`
qualification found additional root-owned vendor runtimes outside the named
system services. Qualification used executable/package fingerprints,
PID/start ticks, ancestry, cgroups and PTY descriptor types. It did not read
environment values, terminal content or session transcripts.

| Host | Named system service                                                                                                  | Additional live vendor scope                                                                                                  |
| ---- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Jan  | Desktop Commander 0.2.47, `KillMode=control-group`, `Restart=always`; no PTY descriptors in its observed process pair | Root Desktop Commander 0.2.48, PIDs `2645270` → `2645489`, in `session-c36659.scope`; the latter has 19 descendants           |
| AWS  | Desktop Commander 0.2.47 with the same kill/restart modes; no PTY descriptors in its observed process pair            | Root Desktop Commander 0.2.48, PIDs `1084853` → `1084895`, in a separate `tmux-spawn` scope, with live shell/work descendants |

Jan's root vendor tree includes `script` → `runuser` → Herdr client `32086`
→ Herdr server `32087`. The server owns five PTY masters and five live fish
shells. This establishes ancestry and resource ownership, not an assertion
that killing any ancestor necessarily kills every detached descendant.
It also does not establish a safe way to retire that ancestor while preserving
vendor session handles, output buffers, remaining jobs and client access.

The named 0.2.47 services restarted under their existing `Restart=always`
policy during the observation window. Their final `NRestarts` values were
295 on Jan and 216 on AWS. No operator service action was issued here. The
first-party units retained PIDs `2580359` and `901845`, start times around
05:33 UTC and `NRestarts=0`. Stopping only the 0.2.47 services would leave
the independently running 0.2.48 vendor runtimes present.

## Disposable recovery results

The [native receipt](2026-09-14-vendor-recovery-native.json) used the installed
v0.2.3 binary, verified against native SHA-256
`56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084`,
with a fresh device ID and private temporary ledger and session directory.

- Durable session identity, cwd and the synthetic environment overlay survived
  store recreation. Public protocol views omitted overlay values; another
  device ID was rejected.
- Native IO completed with `isatty(0)=false`. This is pipe execution, not a PTY.
- Normal supervisor shutdown cancelled its test job.
- After a test supervisor crash, a new supervisor killed the recorded owned
  process group, marked the job `lost` with
  `native_owner_restart_not_reattachable`, and marked its linked task `lost`.
  The old live output snapshot was unavailable. The orphan was reaped.

This matches `crates/commanderd/src/runtime.rs::reconcile_native_orphans`,
`process.rs` and `packages/jobs/src/session.js`. Durable identity is not a
promise to preserve a running process across owner restart.

The [Herdr receipt](2026-09-14-vendor-recovery-herdr.json) used the same binary
SHA-256 as Jan's existing Herdr process:
`f8163eb1e4883cc0650aec9a59d8e9f99824f25b210daa3fbe48221ee1f578f7`.
All configuration, state, sockets and working files were in a new private
directory. Update checks and agent resume were disabled in that private
configuration. No existing Herdr socket was addressed. Egress was not measured.

Separate API clients reached the same disposable PTY shell with its variable
intact. Stopping the disposable server ended that shell and closed its private
sockets. Restart restored the pane ID/layout but created a new shell without
the variable. PID/start/PPID/PGID/TTY records bind both shells to their test
servers. This proves normal restart behavior; it does not prove experimental
live handoff or migration from the observed process tree beneath the vendor runtime.

Both probes reported zero remaining owned processes. The final preservation
check found the same PID/start identities and cgroups for 13 selected existing
Jan terminal/vendor/Herdr processes, including all five Herdr shells. This is
process-preservation evidence, not a claim that private memory contents were
compared.

## Gate disposition and continuation boundary

The operator authorized retirement conditionally on safe recovery/rollback.
The missing condition is technical preservation evidence, not a new approval
token or an expiring authorization artifact. The repository contracts do not
require such an artifact here.

CHE-196 retirement acceptance remains unsatisfied. Current code and the disposable tests do not supply a
lossless transition for the identified existing Herdr/session live state, or
establish that the vendor ancestor can be removed without losing required
handles, output buffers, jobs or client access. A future transition must either prove preservation for that actual
ownership shape, or establish an explicitly accepted quiesced checkpoint after
the affected work is complete. Restarting the vendor service or switching the
first-party release symlink cannot recreate those in-memory handles.

The cutover plan still requires the authorized vendor-off behavioral artifact,
including both client paths, contract actions, restart/remote execution,
executed rollback and post-rollback smoke. CHE-200 currently proves healthy
canary identity plus a blocked promotion, not retirement or stable promotion.
The Jan/AWS scope has not been expanded to make the report green.

`docs/FOUNDATION.md` therefore receives no unpark entry. PRs #93, #92 and #91
were not changed or reconciled. Their serial order remains #93 → #92 → #91
if the operational gate is later satisfied.

The independent recovery review agreed with this disposition. Supporting
metadata, full sanitized qualification receipts, probe sources and their hashes
are indexed in [the evidence manifest](2026-09-14-vendor-recovery-manifest.json).
The operational source bundle is retained under
`~/Overleg/commander/m4-gate-20260914/`.
