# Changelog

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

## 0.2.1

- Native noninteractive `machine.task` closes child stdin after spawn so `codex exec` can complete, and cancels the native child if that closure fails.

## 0.1.0

First cuttable Commander release line. Semver is now a product field, not a placeholder.

- Native `commanderd` ships inside a content-addressed schema-v2 tarball (CHE-215).
- Runtime health and doctor expose cutover diagnostics (CHE-214).
- Foundation through `machine.run`, `machine.task`, Tailscale routing, and edge auth is on `main`.
- Vendor Desktop Commander remains the production rollback path until CHE-199.
