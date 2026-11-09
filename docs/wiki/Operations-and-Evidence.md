# Operations and evidence

## Evidence ladder

```mermaid
flowchart LR
  C[Commit on main] --> CI[Exact-SHA CI]
  CI --> R[Independent review on gated SHA]
  R --> T[Immutable tag/release]
  T --> A[Artifact digest + provenance]
  A --> D[Activated release on target]
  D --> H[Fresh runtime health]
  H --> V[Canary and rollback proof]
  V --> F[Staged fleet rollout]
```

No step proves a later step. A release body is not deployment evidence; a health endpoint is not a canary parity result; a merged PR is not vendor retirement.

## Source and release evidence

Source version comes from `package.json` (`0.3.9` at `1f75f588`); published
artifact identity comes from GitHub Releases and its checksum/provenance files.
Tags run through `v0.3.8` at this writing. Release artifacts are built twice per
architecture on the isolated OCI pool and published by the trusted
`commander-release-publisher` lane with attested provenance, a checksummed plugin
zip, a GHCR image and a docs companion tarball.

Installation, real installed-agent canary, rollback and vendor retirement each
need their own fresh evidence. Re-check GitHub and target evidence before
operational use; this page is not a deployment inventory.

## Health dimensions

| Dimension | Example evidence | Must not be conflated with |
| --- | --- | --- |
| Host health | machine reachable, service manager responsive | adapter credentials valid |
| Gateway health | local API loop responds | target can execute |
| Adapter health | tunnel poll/edge auth succeeds | core Commander health |
| Daemon health | native binary responds with expected mode/version | release activated everywhere |
| Execution health | bounded canary succeeds | rollback works |
| Fleet convergence | expected release on all scoped devices | one canary host |

## Release discipline

1. Freeze exact source SHA and dependency lock state.
2. Run required gates on that SHA and workflow identity.
3. Require independent approval on the gated head.
4. Build once; publish immutable artifacts with digests and provenance.
5. Promote the same bytes between stages—never rebuild between canary and stable.
6. Record activated release identity on the target.
7. Execute canary, failure injection and rollback against the installed agent.
8. Expand in stages with drift detection and stop conditions.
9. Retire vendor components only after replacement and rollback evidence are current.

## Incident triage order

1. Preserve the request/correlation/address and exact release identity.
2. Classify: ingress, auth, policy, route eligibility, daemon, process, filesystem, provider or evidence failure.
3. Compare host health and adapter health separately.
4. Check whether the result was received, accepted, running, applied, verified or compensated.
5. Inspect bounded logs and referenced evidence; do not dump full secrets/environments.
6. Stop further speculative descendants when an ancestor is tainted.
7. Use verified compensation/rollback where defined.
8. Capture the reusable failure pattern in tests/runbook/ADR.

## Freshness rules

Evidence should record:

- observed-at time and expiry/freshness class;
- source SHA and, where relevant, workflow identity;
- release/tag and artifact digest;
- target/device and adapter identity;
- principal and policy decision identifiers;
- request/job/audit correlation;
- whether the claim is source, artifact, deployment or runtime truth.

## Documentation maintenance

- Update snapshot pages only with a timestamp and exact evidence.
- Update reference pages when contracts/invariants change.
- Add or amend an ADR before silently changing a design decision.
- Generate code/dependency views from source and fail CI on stale generated output.
- Avoid copying volatile PR/runtime status into multiple pages.
