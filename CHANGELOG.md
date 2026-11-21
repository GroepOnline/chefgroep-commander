# Changelog

## Unreleased

- **Security gate**: `npm audit --audit-level=high` replaced by
  `scripts/ci/npm-audit-check.mjs` — a deterministic GHSA filter driven by
  `scripts/ci/audit-allowlist.json` (id, package, expiry, reason). Unblocks the
  unpatched picomatch advisory GHSA-fc5q-39xc-vjpf (CVE-2026-112366, no released
  fix) until 2026-12-18 while staying fail-closed for every new or expired
  advisory. Approved by Joep 2026-11-18 (1GR-1005); regression test
  `tests/ci/audit-allowlist.test.mjs`.
- **Estate consolidation (wave 0)**: add `docs/plans/2026-11-16-estate-consolidation.md`
  with the live branch/PR audit and the wave plan; work claimed by Devin session
  `devin-74a784eb` (Linear 1GR-988, Notion "Estate Consolidatie — Plan
  2026-11-16").
- **Estate consolidation (wave 1)**: 16 cherry-verified stale refs verwijderd;
  `ci-failures/` ledger-data gearchiveerd op deze branch en de
  `ci-failure-ledger` ref verwijderd (1GR-988).

## 0.3.0

Consolidation release: every valuable unique delta from the recovery/research
branch ecosystem is either landed here or explicitly archived; CI runs on the
isolated OCI ARC pool; release publishing is a separate trusted lane. The
previously drafted 0.2.5 section is folded into this release (no 0.2.5 tag
exists).

### Features

- Consolidated source queue with ancestry preservation, cancellation-safe fail-closed merge gate, strict JWT segments, case-insensitive bearer schemes, isolated audit-path checks and fleet-listen cleanup.
- Operator logout/browser regressions, bounded privacy-safe CLI analytics and shared search-result limits.
- Portable OpenAI/Codex plugin packaging now includes nine first-party governed workflows; endpoint and registered app mapping remain deployment configuration, never credentials.
- Feature-detected, read-only browser WebMCP snapshot tool reuses the authenticated operator UI and rejects stale or unauthorized observations.
- Trusted tag publisher source now bundles a checksummed plugin and attested multi-platform GHCR image from the verified native artifacts. Publication, installed-runtime and real ChatGPT/WebMCP acceptance are separate pending gates until evidenced.
- Policy: distinct interactive and background workload execution envelopes, separate rate-limit quota buckets, and typed non-upgrading workload identity (CHE-191, #93).
- Targets: placement resolver with exclusive leases, ordered floor evaluation, lifecycle constraints, and concurrency enforcement without tool-surface explosion (CHE-192, #92).
- Evidence: ChefShare content-addressed evidence refs and Brain-safe statement sanitization rejecting audit/credential secrets and terminal blobs (CHE-193, #91).
- Gateway: consolidated queue, component operator web UI and Cloudflare contract surface (#129); ChatGPT developer-mode tunnel install path fixed (#117).
- Files: secure atomic staging for release artifacts (#133).
- Release hierarchy: formal v0.0.1 genesis anchor and complete hierarchy documentation.

### Security and correctness

- Removed the OAuth-gated arbitrary local-execution path from the Cloudflare compatibility surface; `local_action` is now a disabled endpoint behind fail-closed ChefGroep Auth (exact-array scopes, redaction, upstream deadlines, bounded responses) with test-enforced absence of process/network executors.
- Job state paths: banned home-dir locations are rejected through symlinks (canonical ancestor resolution) and the validate/mkdir symlink-swap race is closed by writing through the canonical path.
- Cancelling an exited job no longer probes or signals a possibly-reused process-group id; terminal ledger receipts are preserved.
- Bounded search reads size their buffer from the observed stat length and fail closed on post-stat file growth.
- Operator web: same-origin logout restored (`Referrer-Policy: same-origin`) while keeping strict CSRF/origin validation; cross-origin logout with a stolen CSRF token is still rejected and the session survives.
- Verification helper no longer defaults to the shared loopback gateway; explicit `--url` or `--isolated` is required.

### CI, runners and release trust

- General CI (including CodeQL, artifact builds, graph refresh and release readiness) runs on the isolated OCI ARC ephemeral pool (`commander-ci-ephemeral` / `commander-ci-oci`) with an admission/security smoke (#143, #153).
- Azure Spot runner lanes (`pr-isolated`, `heavy`, `artifact-pr`) are retired; their provisioning scripts are removed and a shared pinned toolchain bootstrap remains for trusted infrastructure.
- Release publishing is tag-gated and isolated on the trusted `commander-release-publisher` runner group with a secretless admission smoke; ephemeral CI never receives release credentials. Artifact integrity stays builder-independent: build-twice digest comparison, installer dry-run verification, and publish-side manifest/source/digest re-verification with monotonic release gates.
- Documentation: agent execution latches; the 2026-09-26 runner trust audit is retained as clearly-labeled historical evidence with a current-status header.

### Refactor

- Code quality optimizations across ingress tunnel CLI and job supervisor (#106); CodeFactor empty-fallback cleanups (#145 lane).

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
