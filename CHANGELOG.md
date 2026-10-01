# Changelog

## 0.2.5

- Consolidated source queue with ancestry preservation, cancellation-safe fail-closed merge gate, strict JWT segments, case-insensitive bearer schemes, isolated audit-path checks and fleet-listen cleanup.
- Operator logout/browser regressions, bounded privacy-safe CLI analytics and shared search-result limits.
- Portable OpenAI/Codex plugin packaging now includes nine first-party governed workflows; endpoint and registered app mapping remain deployment configuration, never credentials.
- Feature-detected, read-only browser WebMCP snapshot tool reuses the authenticated operator UI and rejects stale or unauthorized observations.
- Trusted tag publisher source now bundles a checksummed plugin and attested multi-platform GHCR image from the verified native artifacts. Publication, installed-runtime and real ChatGPT/WebMCP acceptance are separate pending gates until evidenced.
- Policy: distinct interactive and background workload execution envelopes, separate rate-limit quota buckets, and typed non-upgrading workload identity (CHE-191, #93).
- Targets: Placement resolver with exclusive leases, ordered floor evaluation, lifecycle constraints, and concurrency enforcement without tool-surface explosion (CHE-192, #92).
- Evidence: ChefShare content-addressed evidence refs and Brain-safe statement sanitization rejecting audit/credential secrets and terminal blobs (CHE-193, #91).
- Ops: recorded isolated authenticated alpha and public ingress evidence (#104).
- Refactor: code quality optimizations across ingress tunnel CLI and job supervisor (#106).
- Release hierarchy: added formal v0.0.1 genesis anchor and complete hierarchy documentation.
- Rollback target: v0.2.4.

## 0.2.4

- Opt-in privacy-safe gateway telemetry with Sentry and PostHog adapters (CHE-248, #105, ADR-0018).
- Retirement workloads, logical dispositions, and native recovery proofs (#103).
- Bounded Herdr ancestor preservation evidence (#102).
- Vendor session recovery blocker evidence and gate qualification (#101).
- Rollback target: v0.2.3.

## 0.2.3

- Remote `machine.screenshot` hops authenticate the caller before device routing or forward (CHE-222, #90).
- Native `commanderd` content-addressed snapshot store with full and selective revert; Node `SnapshotStore` stays the compatibility path (CHE-165, #94).
- Optional gateway OAuth introspection with principal-bound MCP sessions (ADR-0015, #88).
- ChatGPT workspace App surface and real installed-agent canary evidence on v0.2.2 (#83).
- Provenance: unique-diff census classifier and class B prune eligibility checks (#95).
- Fleet inventory: record verified artifact digests during installation and match the running gateway's startup release and native binary before promotion. Installer digest records reject symlinks, FIFOs and conflicting concurrent publication (CHE-200, #100).
- Cloud Agent bootstrap fails closed on Node <22.22.1 and image Git LFS filters; CI artifact smoke runs on isolated capacity (#84, #85).
- Rollback target: v0.2.2.

## 0.2.2

- Package locked production JavaScript dependencies inside release artifacts.
- Rollback target: v0.2.1.

## 0.2.1

- Native noninteractive `machine.task` closes child stdin after spawn so `codex exec` can complete, and cancels the native child if that closure fails.
- Rollback target: v0.2.0.

## 0.2.0

- Standalone target fabric and provisioned compute architecture (ADR-0009).
- Daytona browser desktop profile and computer-use readiness verification (ADR-0012).
- Core/provider/extension standalone boundary isolation (ADR-0010, #62, #63).
- Request-scoped execution budgets and rate-limited leases (#58, #80).
- Rollback target: v0.1.0.

## 0.1.0

First cuttable Commander release line. Semver is now a product field, not a placeholder.

- Native `commanderd` ships inside a content-addressed schema-v2 tarball (CHE-215).
- Runtime health and doctor expose cutover diagnostics (CHE-214).
- Foundation through `machine.run`, `machine.task`, Tailscale routing, and edge auth is on `main`.
- Vendor Desktop Commander remains the production rollback path until CHE-199.
- Rollback target: none (vendor fallback).

## 0.0.1

Genesis bootstrap release.

- Initial repository genesis, core architecture bootstrap, and donor specification.
- Upstream donor baseline pin: Desktop Commander v0.2.47 (CHE-161, #1).
- Baseline architecture, security model, and execution roadmap definition (ADR-0001 through ADR-0004).
- Rollback target: none (Genesis).
