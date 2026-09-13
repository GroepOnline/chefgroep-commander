# Fleet visibility contract

Human-readable answer to "where is Commander actually running, what version, and
what is it doing". This is the product-layer contract for CHE-200 fleet inventory
plus the run/lease, evidence and audit data that already exists in the substrate.
It defines what the views must show and where each field comes from. It does not
pick a UI framework or add a new top-level Kater tool.

Authority: `docs/fleet-assignment.schema.json` (assignment ledger),
`docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md` (identity
states), `docs/SECURITY.md` (audit fields and redaction), CHE-200 acceptance.

## Rules

- Enrollment, authentication, connectivity and health are four columns, never one
  merged status (ADR-0017).
- Offline or unreachable devices are listed and counted separately. They are never
  shown as converged, healthy or successfully rolled out (CHE-200,
  `scripts/fleet-assignment.mjs` `offline_is_exception_not_success`).
- Identity is `device_id` and public-key fingerprint. Hostname is a display label.
- Version truth is the triple `version` / `source_sha` / `artifact_digest` read
  from the installed release manifest on the device
  (`deploy/linux/read-release-manifest.mjs`), compared with the desired triple.
  A matching version string with a different digest is drift.
- Views show redacted metadata only: command hashes, evidence references, blob
  refs and counts. Raw command strings, environment, secrets and bulk output are
  not rendered from these views (`docs/SECURITY.md`; ADR-0005).
- Every row and every run links to SHA-scoped evidence; a green row without a
  bound source SHA and digest is not proof.

## View 1 — Fleet

One row per enrolled or pending device.

| Column               | Source                                                           | Notes                                                            |
| -------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| device               | `device_id`, display name, OS                                    | hostname is a label                                              |
| trust / enrollment   | ADR-0017 `enrollment`                                            | `pending` shows fingerprint + pairing code for operator approval |
| fingerprint          | device public key                                                | hex, truncated with full value on hover/detail                   |
| connectivity         | `online` / `offline`, `last_seen`                                | from gateway route table / heartbeat                             |
| connection / session | active gateway connection id, open `session_id`s                 | ADR-0002 addressing                                              |
| version              | installed manifest `version`                                     |                                                                  |
| source SHA           | installed manifest `git_sha`                                     |                                                                  |
| artifact digest      | installed tarball SHA-256                                        |                                                                  |
| desired version      | CHE-200 assignment `desired.source_sha` / `artifact_digest`      | per ring                                                         |
| drift                | desired ≠ observed on SHA or digest, or config drift             | `drifted` health                                                 |
| capabilities         | daemon-reported capability set (screen, native search, targets…) |                                                                  |
| health               | `healthy` / `degraded` / `unhealthy` / `drifted` / `offline`     | schema enum                                                      |
| active run / lease   | current `run_id`, lease capability, expiry                       | from #92 placement/lease state once landed                       |
| last error           | last audited failure class + timestamp                           | class, not raw output                                            |

Filters: ring, health, drift, offline, enrollment state, version.

## View 2 — Device runs

Selecting a device shows its active and recent runs.

| Column                   | Source                                                              |
| ------------------------ | ------------------------------------------------------------------- |
| caller / human principal | audit `principal_id` (ADR-0015 subject or static identity)          |
| interactive / background | workload kind from the #93 policy ledger                            |
| agent / client           | client identity / `clientInfo` fingerprint                          |
| start, duration          | audit timestamps                                                    |
| action                   | protocol method / tool name                                         |
| policy                   | allow / deny with denial class                                      |
| result                   | `RunResult` status, exit class, budget outcome                      |
| evidence refs            | `snapshot_id`, `audit_id`, blob refs, ChefShare `EvidenceRef` (#91) |

Run detail expands to `device_id/session_id/job_id`, lease fields (ADR-0017),
mutation references and `files_changed` manifest. It never expands to the raw
command string by default.

## View 3 — Audit / logs

Live tail plus historical query over the hash-chained audit store
(`packages/audit`, FTS5 over redacted metadata).

- Query keys: `device_id`, `run_id`, `principal_id`, `session_id`, `workload_id`,
  action, result, time range.
- Live tail is a bounded window with a cursor, the same envelope the protocol
  uses for output windows; no unbounded streaming into a browser.
- Checkpoint verification status of the chain is visible per device.
- Enrollment, rotation, revoke and lease-denied events (ADR-0017) appear here.

## View 4 — Releases / rollout

One row per release identity, then per ring.

| Field                                                                                      | Source                                                                                    |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| desired release                                                                            | `vX.Y.Z`, source SHA, artifact digest (GitHub Release + manifest)                         |
| rollback target                                                                            | Release body `Rollback target:` and per-device `rollback.sh` availability                 |
| devices on desired                                                                         | count + list, matched on SHA and digest                                                   |
| devices behind                                                                             | still on previous Commander release, or vendor Desktop Commander                          |
| devices offline                                                                            | separate count; excluded from convergence                                                 |
| ring                                                                                       | canary → small batch → remaining supported fleet; state per                               |
| `docs/fleet-assignment.schema.json` (`preflight` … `verified`, `rolled_back`, `exception`) |
| last smoke                                                                                 | remote execution, restart/reconnect, post-rollback smoke timestamps and result per device |
| promotion                                                                                  | blocked / allowed, with the blocking reason (`promotion_blocked`)                         |

Convergence is declared only when every online supported device matches the
desired SHA and digest, every ring passed its gates, and exceptions are listed
explicitly. That report is the CHE-200 acceptance artifact and the input to the
CHE-196 retirement gate.

## Data path before any UI

1. CHE-200 inventory collector: per device, read the installed manifest, service
   state, health and capabilities; emit `fleet-assignment/v1` entries against the
   desired release. Offline devices emit `health: offline`. Implemented by
   `deploy/linux/inventory-probe.mjs` + `scripts/fleet-inventory.mjs`
   (`docs/fleet-inventory.schema.json`, usage in `docs/MIGRATION.md`; PR #100).
   The recorded tarball digest comes from `install-artifact.sh`'s
   `releases/<sha>.artifact.sha256` record.
2. Gateway exposes the route table (connectivity, sessions, active leases) and
   the device registry (ADR-0017 states) as read-only structured results.
3. Audit query API over the existing store with the keys above.
4. Only then a human interface renders Views 1–4 from those three sources.
