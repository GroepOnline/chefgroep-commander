# CHE-199 vendor-off canary procedure

Original proposal: 2026-09-17, PR #107. Revised 2026-09-26 in recovery PR #135.
Status: future procedure; no execution host admitted and no live changes authorized
by this recovery. Historical source claims and current verification are separate.

## Historical evidence

The September 17 proposal reported v0.2.3 canary and rollback on Jan/AWS, referring
to `docs/audit/2026-09-14-v0.2.3-canary-and-rollback.md`. That report concerns its
own release, artifact and time. It does not prove a current installed release,
current reachability, vendor-off parity, or a real ChatGPT attachment.

The old hard-coded device ID, release SHA and digests are historical examples,
not inputs for a new run. The historical local preparation record is
[here](../audit/2026-09-17-local-preparation-baseline.md). The old proposal also
named `scripts/generate-vendor-off-evidence.mjs`, which is not an implemented
collector in this tree; do not treat its example output as executed evidence.

## Infrastructure admission for a future run

Issue [#136](https://github.com/GroepOnline/chefgroep-commander/issues/136) records
the September 26 runner/branch inventory. Its host observations are dated inputs,
not a live target selection. In particular:

- `bc-scan-arm` has five runners owned by other repositories. Preserve them.
- `bc-scan-2` has a privileged legacy runner requiring a separate isolation review.
  Reachability alone cannot admit it for untrusted PR execution or canary work.
- Jan's failed ping does not establish permanent unavailability. AWS observations
  do not establish present availability. Neither is an assumed fallback.
- `chef-control-az-01` is permanently retired and is never a target or fallback.

For any later canary plan, record a fresh UTC timestamp, Tailscale node identity,
SSH-verified hostname and architecture, effective service user, service scope,
installed release path, source SHA, artifact and native digests, and unrelated
workloads that must survive. Bind these observations to the exact selected host.
If a check is missing, target admission remains blocked. No text substitution of
old hostnames is evidence. A fresh read-only runner audit also does not authorize
a deployment or vendor shutdown.

## Preparation and release identity

Before requesting approval for a live change:

1. All mandatory CI controls pass on the same candidate PR-head SHA on a proven
   isolated lane; retain the exact-head review latch from `AGENTS.md`.
2. Follow [RELEASE.md](../RELEASE.md), [CANARY.md](../CANARY.md) and
   [MIGRATION.md](../MIGRATION.md) for the actual supported release/install path.
3. Verify immutable manifest, source SHA, architecture, artifact SHA-256 and native
   SHA-256 against installed bytes; reject mutable/latest or mismatched inputs.
4. Record private backups and a concrete restoration procedure for the selected
   host. Never commit credentials, full environment or raw process arguments.
5. Prepare a separate disposable canary workspace and isolated job/audit state.
   Canceling a completed job does not remove it from the persistent registry.
6. Prepare the exact proposed service changes, scope and rollback for separate
   infrastructure approval. Do not start offline PR runners as a prerequisite.

## Future execution and acceptance

Only after separate approval, run the supported collector with the freshly
verified host/device/release inputs. `scripts/canary-runtime-collector.mjs` and
`scripts/chatgpt-app-canary.mjs` are source-level entry points; inspect their
current options before composing a run. No historical command here is runnable
production authority.

A complete result needs all of the following, each labeled with its own evidence:

| Claim | Required proof |
|---|---|
| Installed candidate | Exact immutable release identity and byte digests |
| Vendor off | Verified vendor service/process state throughout parity tests |
| Functional parity | HTTP and stdio operations, policy denials, bounded jobs, file transactions, reconnect and cancellation |
| Real ChatGPT attachment | Actual client OAuth/consent, discovery, workspace card and authorized bounded action |
| No unexpected egress | Decoded network observations and allowed destinations; grep of binary pcap is not proof |
| Rollback | Executed restoration to the previous immutable artifact, health/identity and parity rechecked |
| Unrelated services preserved | Before/after evidence for the protected workloads |

Stopping a vendor service unsuccessfully, using a substitute workload, or passing
a local MCP fixture does not satisfy vendor-off or real-client acceptance. Stop
promotion on any failed required check; retain evidence and investigate.

Store bounded redacted machine-readable results with timestamps, source and
artifact identities, fixture/real-client distinction, tested operations and
remaining blockers. Report to the owning GitHub issue; `CHE-199` is a historical
Linear reference, not a valid GitHub issue number. Do not mark acceptance complete
from a template, a health response or a historical rollback.

## Scope of the September 26 recovery

This recovery reviews source, tests isolated local fixtures, repairs PR #135 and
audits runners read-only. It performs no deployment, vendor stop, runner start,
secret change, registration change, branch deletion or automatic merge. No current
canary target or runtime acceptance is asserted by this procedure.
