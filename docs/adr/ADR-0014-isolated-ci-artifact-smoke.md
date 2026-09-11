# ADR-0014: Isolated CI artifact smoke builds

Status: accepted
Date: 2026-09-11

## Context

CI previously routed pull-request artifact smoke builds to `artifact-pr` with
Zig, and main-branch smoke builds to `artifact-builder` with a container. Main CI
run [34558874209](https://github.com/GroepOnline/chefgroep-commander/actions/runs/34558874209)
completed its five `heavy` jobs but its `artifact-smoke` job remained queued
without a runner. The repository's AWS `artifact-builder` runner was offline
when inspected on 2026-09-11. The separate organization release publisher built
the same commit successfully; its availability to the CI workflow was not
established. Repository runner inventory does not establish organization runner
eligibility or capacity.

## Decision

The nonpublishing CI `artifact-smoke` job always uses the existing isolated
`artifact-pr` runner and pinned Zig backend, for both pull requests and main.
This deliberately replaces branch-based smoke routing from PR #69. Smoke
verification does not require the trusted release publisher's container access.

The job still builds the exact event commit with Rust 1.98.0, Zig 0.16.0 and
cargo-zigbuild 0.23.4. It targets glibc 2.36 and retains the native artifact,
checksum, expected-commit installation, `--require-native`, extraction and live
native gateway smoke assertions. It remains a required input to `merge-gate`.
The container image is explicitly empty, preventing an inherited value from
selecting the Docker backend.

The production release workflow is unchanged. Trusted container builds and
publishing remain on `artifact-builder`; pull requests receive no Docker,
generic `heavy` runner, publishing credentials or additional permissions.
No runner labels, groups, hosts or services change. Existing dependency sources
and pinned tool versions remain the same; this adds no network destinations.

## Consequences and verification

Main CI smoke now shares isolated Zig capacity with pull requests. A busy runner
may still queue work; this decision removes CI smoke's dependency on a separate
trusted builder, not capacity limits. Main smoke validates the Zig-built native
artifact, while the independent release workflow validates its container-built
release artifact. CI smoke success does not prove release publication or live
deployment health.

Workflow regression tests enforce unconditional isolated smoke routing, pinned
Zig selection, retained smoke assertions and unchanged trusted release routing.
Workflow lint checks the resulting Actions configuration. Native builds and
runtime smoke checks execute on the declared CI runner, never the operator
laptop.
