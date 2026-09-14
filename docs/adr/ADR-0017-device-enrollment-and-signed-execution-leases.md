# ADR-0017: Device enrollment by keypair pairing and signed execution leases

Status: Proposed
Date: 2026-09-13
Issue: CHE-191 (device enrollment half; PR #93 covers the workload half)
Related: ADR-0002, ADR-0003, ADR-0015, ADR-0016, `docs/SECURITY.md`

## Context

Commander today authenticates devices with a configured bearer secret shared
between gateway and daemon. `docs/SECURITY.md` already states that device identity
must evolve toward per-device keypairs or an mTLS-equivalent authenticated
channel. CHE-191 asks for one-time device pairing with a generated keypair,
durable device identity with automatic reconnect, rotate/revoke/re-enroll, and no
permanent shared fleet token.

Four questions are routinely conflated and must stay separate:

| Question                                       | Answered by                                                                   | Owner                           |
| ---------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------- |
| Who is asking?                                 | Human/client authentication (static bearer, OAuth introspection per ADR-0015) | gateway                         |
| Which machine is speaking?                     | Device identity (this ADR)                                                    | gateway + daemon                |
| Which process or agent acts for that identity? | Workload identity (#93, CHE-191)                                              | gateway policy ledger           |
| What may this combination do, here, now?       | Capability/task lease (this ADR, `Policy.lease()`)                            | gateway issues, daemon verifies |

The vendor donor's live device inventory shows the same hostname enrolled twice
with two different device IDs, and offline devices still shown as "token valid".
That is the evidence for two rules below: hostname is never identity, and
enrollment, authentication, connectivity and health are four distinct states.

## Decision

### Device identity

- On first start `commanderd` generates an Ed25519 keypair. The private key never
  leaves the device. When a hardware or OS keystore is available (TPM, Secure
  Enclave/Keychain, Secret Service) the key is created there; otherwise it is an
  owner-only `0600` file under the daemon's XDG state directory.
- `device_id` is a random, permanent identifier minted by the control plane at
  enrollment and bound to the public key. It is not derived from hostname, MAC,
  machine-id or the key itself. Hostname and OS are display attributes only.
- Reconnects prove possession of the private key (signed challenge or
  mTLS-equivalent client certificate issued against that key). No username,
  password or fleet-wide secret is involved after enrollment.
- The transport stays private (Tailscale / gateway-to-device per ADR-0002). This
  ADR does not open any public daemon port.

### Pairing (enrollment)

- An unenrolled daemon exposes a short pairing code and its public-key
  fingerprint locally (log, `doctor`, and any future device UI). It does not
  connect as a trusted device.
- The operator sees the pending device in the human Commander interface as
  `<display name> · <os> · new device · fingerprint <hex:…> · code <digits>`.
- Enrollment completes only when the operator confirms that the fingerprint and
  code shown by the control plane match the ones shown on the machine, then
  approves. This is the "verify on both sides" step; it is mandatory and cannot be
  skipped by configuration.
- The control plane then records `device_id ↔ public key ↔ approving principal ↔
timestamp` in the audit chain and issues the short-lived credential. Pairing
  codes are single-use and expire.
- Rotation issues a new keypair on the device and re-runs approval for the new
  fingerprint; the old key is revoked in the same transaction. Revoke is
  per-device and immediate: it invalidates that device's credential and every
  lease bound to that `device_id`, nothing else. Re-enroll is a new pairing with a
  new `device_id`; the old identity stays in audit history.

### Four separate states

Every device row and API response carries these independently:

1. `enrollment`: `pending` | `enrolled` | `revoked`.
2. `authentication`: last successful key proof and credential expiry.
3. `connectivity`: `online` | `offline`, with `last_seen` and current
   connection/session identifiers.
4. `health`: the CHE-200 observed health (`healthy` | `degraded` | `unhealthy` |
   `drifted` | `offline`) plus version, source SHA and artifact digest.

An enrolled, authenticated device that is offline is still offline. A valid
credential is never presented as availability.

### Signed execution leases

- For each action the gateway mints a short-lived signed lease containing at
  least `principal_id`, `workload_id`, `device_id`, `run_id`, `capability`,
  `expiry` and a `nonce`. Existing request-scoped budgets (`Policy.lease()`)
  are carried inside it.
- `commanderd` accepts a lease only if it is signed by a trusted gateway key,
  names this daemon's own `device_id`, names the requested action/capability,
  has not expired and the nonce has not been seen. Anything else is denied
  before execution and audited as a denial.
- Before starting the action, `commanderd` atomically claims the signed
  issuer/key identifier and nonce in a durable device-local replay store. The
  claim must be committed before any execution side effect. Concurrent requests
  for the same lease cannot both claim it; restarting the daemon must not make
  a claimed lease usable again.
- Claims remain until the signed expiry plus the allowed clock-skew window.
  Validation and retention use the same bounded clock-skew policy. An
  unavailable, corrupt or unwritable replay store denies execution; an empty
  in-memory fallback is forbidden. A crash after claiming but before execution
  consumes that lease, so a retry needs a newly authorized lease.
- Leases are proof of authorization for one bounded action; they are not session
  credentials and are never reused across devices or runs.
- Compromise of one device therefore exposes only that device's key and its
  live leases. Revoking `jan` does not touch `joep`, `aws`, `bc-scan-1` or any
  other device.

## Consequences

- The shared bearer between gateway and daemon becomes a bootstrap/compatibility
  path with a documented retirement gate; it is not the long-term model and must
  not be reintroduced as "fleet token".
- Gateway needs a signing key and a device registry (public key, `device_id`,
  enrollment state, revocations). Per ADR-0002 the gateway stays stateless about
  execution; the device registry is control-plane configuration/state, not PTY or
  job state.
- Audit gains enrollment, approval, rotation, revoke and lease-denied events with
  fingerprints, never private keys.
- The fleet view (`docs/FLEET-VISIBILITY.md`) shows trust/enrollment and
  fingerprint next to connectivity, health and version, and never collapses them
  into one "status".
- Sequencing: this ADR is implemented after the `v0.2.3` cut and the CHE-200 ring
  rollout (`docs/plans/2026-09-13-001-v0.2.3-cutover-plan.md`). #93 lands first as
  the workload half; the device half follows in its own PRs with tests for
  pairing mismatch, expired/replayed lease, concurrent nonce claims, replay
  after daemon restart, claim-before-execution crash recovery, replay-store
  failure, expiry/skew retention, wrong-device lease and per-device revoke
  isolation.

## Rejected alternatives

- Copying the vendor donor's bearer-token-per-device model: still a long-lived
  shared-style secret, no bidirectional verification at pairing, and its live
  inventory demonstrates duplicate identities per hostname.
- Hostname or machine-id as `device_id`: not unique, not stable across
  reinstalls, and leaks host naming into identity.
- Per-command human re-authentication: violates CHE-191 acceptance ("normal
  ChatGPT Commander use does not require re-auth per command"); leases bound to
  an already-authenticated principal solve this without a permanent secret.
