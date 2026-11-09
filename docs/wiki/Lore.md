# Lore

Data collected on **2026-09-24** from local Git history through `603dc02ef0e2f53e3afc0c7ba91624359d8c4887`, extended to `main@1f75f588` on **2026-11-09**. This is a history of source changes and recorded milestones, not a current deployment report.

## Eras

### Design and donor baseline: 2026-08-23–24

The first commit, `b4cf9be` on **2026-08-23**, established architecture and execution planning. Separate security, roadmap and donor-policy documents followed the same day.

On **2026-08-24**, `9dc8fda` pinned Desktop Commander 0.2.47 and its audit baseline. `b9105a8` stripped telemetry, vendor remote and headless extras. Protocol/audit (`ccb9e3b`), job supervision (`b20d0c4`), transactional files (`5411884`) and loopback MCP gateway (`08ea4f2`) arrived that day.

These changes explain why the repository contains both a complete donor tree and a smaller compatibility package. `docs/UPSTREAM-BASELINE.md` treats the donor as evidence, not a production target.

### Device runtime and private transport: 2026-08-25–31

On **2026-08-25**, policy, tasks, Linux service work and explicit private device routing expanded the initial substrate. Native process implementation history begins **2026-08-28** in `crates/commanderd/src/process.rs` at `44da0eb`.

On **2026-08-29**, optional OpenAI ingress and trusted desktop capture appeared in the change history. Native embedded search (`604e448`) and runtime health/reconciliation (`e96624f`) followed on **2026-08-30**. The `v0.1.0` tag was created **2026-08-31**.

### Target fabric and verified operations: 2026-09-01–08

Daytona provider foundation (`4645f57`) and review fixes (`5b77f44`) landed **2026-09-01**, alongside control-contract and CI convergence.

On **2026-09-06**, `ef1d3c9` tightened the standalone-core boundary, while `c15ba47` and `8515fe1` added bounded asynchronous verification and scheduling. The workspace patch adapter (`997a4c5`) and optional tunnel installer (`2aac9c4`) followed **2026-09-08**, the creation date of tag `v0.2.0`.

The technical rationale is in `docs/adr/ADR-0010-standalone-core-extension-boundary.md` and `docs/adr/ADR-0011-async-verification-and-bounded-speculation.md`.

### Artifact and recovery hardening: 2026-09-09–14

On **2026-09-09**, browser-target support (`db5f0ad`) and locked production dependency bundling (`54c9d9f`) expanded artifact completeness. Tags `v0.2.1` and `v0.2.2` were created that day.

On **2026-09-11**, the ChatGPT workspace surface and real-agent canary evidence (`8c12bd7`) arrived, followed by isolated artifact CI and Node/FTS5 boot checks.

On **2026-09-14**, native snapshots (`eb30a02`), authenticated screenshot hops (`69b4345`), fleet inventory/digest records (`aafceef`) and `v0.2.3` (`2a1f058`) formed a storage/security/release milestone. Recovery reports from this period distinguish live workload ownership from service status; see `docs/MIGRATION.md`.

### Workloads, evidence and optional diagnostics: 2026-09-15–23

Privacy-bounded gateway diagnostics landed at `ac2d624` on **2026-09-16**, also the `v0.2.4` tag date.

On **2026-09-17**, workload policy (`0cef35d`), placement leases (`dae7eee`) and typed evidence/Brain-safe statements (`33ea0ab`) expanded the optional execution fabric. Documentation recorded canary/rollback results, but those remain historical observations rather than proof of today's fleet.

The installable ChatGPT developer-mode tunnel fix (`f79b081`) is dated **2026-09-23** and is the local default-branch history baseline.

### Release-workflow branch: 2026-09-20–24

This feature branch added automated tag/release workflow commits dated **2026-09-20**, followed by permission and patch-hygiene changes (`603dc02`) on **2026-09-24**. Their timestamps overlap the previous era because Git ancestry and author timestamps are different orderings. The branch landed; `release.yml` later became the non-publishing readiness preflight.

### Consolidation, fleet bind and control spine: 2026-09-25–2026-11-09

On **2026-09-24–25** the gateway grew an optional authenticated tailnet fleet listener (`6946eee7`, `06800704`, `aeadd33f`): every non-loopback bind now requires configured authentication. **2026-09-25** consolidated the queue, operator web UI and Cloudflare contract surface (`9690c95c`, #129) and secured atomic staging for release artifacts (#133).

Late September moved all general CI onto the isolated OCI ARC ephemeral pool (`c3964e17`, #143) and retired the Azure Spot lanes; release publishing became a tag-gated trusted lane on `commander-release-publisher` (ADR-0022). **v0.3.0** folded the drafted 0.2.5 line into the consolidation release.

October and early November added registered operator sessions (ADR-0024), the opt-in SPACE sandbox provider with `target.execute` admission plus the independent CUA computer extension (ADR-0023), the SAIL provider variant, and the serverless control-graph spine with allowlisted source-graph steps and hash-chained walks (ADR-0025–0028). `machine.devices` joined the catalog as read-only discovery. The portable plugin grew ten governed workflow skills and now ships as a checksummed release companion. Tags run through **v0.3.8**; head source is `0.3.9`.

## Longest-standing features

| Surviving path | First path commit | Path-touching commits through this HEAD |
| --- | --- | ---: |
| `packages/protocol/src/address.js` | 2026-08-24, `ccb9e3b` | 1 |
| `packages/jobs/src/supervisor.js` | 2026-08-24, `b20d0c4` | 16 |
| `packages/mcp-compat/src/server.ts` | 2026-08-24, `b9105a8` | 2 |
| `crates/commanderd/src/process.rs` | 2026-08-28, `44da0eb` | 6 |

These counts include introduction. One path commit means zero later recorded path edits, not that no surrounding code changed.

## Replaced and transitional behavior

On **2026-08-24**, donor hosted remote, telemetry and headless extras were removed from the retained compatibility runtime. Their original upstream introduction dates are outside this repository's history; the pinned donor remains available for comparison.

The Node search fallback arrived with the **2026-08-24** file-engine lane; native embedded search landed **2026-08-30**. The fallback still exists for unconfigured native environments, so it is transitional rather than deleted.

Native supervision introduced in **August 2026** and snapshot ownership added **2026-09-14** are staged rewrites, not a single total replacement of every Node subsystem. Gateway workspaces still compose the Node file engine at this HEAD.

## Growth trajectory

The history covers roughly one month: **89 August commits** established the foundation and **98 September commits** expanded contracts, artifact gates and acceptance tooling. The structure at that snapshot had 15 Node packages and 2 Rust crates; head now has 19 manifests plus `packages/plugin` and the same 2 crates.

The `v0.0.1` tag was created **2026-09-17** as a genesis anchor; that tag date should not be confused with the first source commit on **2026-08-23**. Tag creation and release publication are separate events.

See [by the numbers](By-the-Numbers.md), [decisions](Design-Rationale.md) and [deployment](Deployment.md).
