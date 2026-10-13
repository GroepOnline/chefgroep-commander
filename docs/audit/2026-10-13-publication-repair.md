# Commander publication repair — 2026-10-13

PR #185 was reviewed at `1f2ad91b44ef5a909392a06d18e2e3c3eae8da72`
in separate correctness/security and maintainability passes. No blocker was
found. The twelve readiness tests, ShellCheck and graph freshness passed locally;
the exact-head GitHub `merge-gate`, native, Node, security, CodeQL and both artifact
builds succeeded. It merged as `2c569389f8fd0d01923fa0e730715261c8dc6ffd`.

The immutable annotated `v0.3.0` tag still resolves to
`656362c360f7d5be245254eddbdbd1b1a9e0d50d`. Failed dispatch run `38199212326`
built both runtime artifacts but stopped at the AMD64 image identity probe,
before its first registry push. Authenticated GHCR reads returned
`404 MANIFEST_UNKNOWN` for `v0.3.0`, `v0.3.0-amd64` and `v0.3.0-arm64`.
No registry recovery, deletion or retagging was performed.

The verified AMD64 tarball from that dispatch has SHA-256
`c94a40ff2b449061dd2da17418e8afe1a2863d30fa754bb1c8855102ac31e133`.
Its manifest source and inner binary digest were checked before execution.
Both a bare invocation and `--help` return exit 2 plus `usage: commanderd`,
matching the native source and artifact builder's contract. The image publisher
incorrectly required exit 0.

The repair accepts only exit 2 with the usage diagnostic, rejecting spawn errors,
signals and other output. The independent native/gateway MCP smoke remains
mandatory for both architectures before any registry write. The image publication
shell script is selected from the exact reviewed main dispatch commit; runtime
artifacts, Dockerfile and gateway probe remain bound to the existing immutable
tag. Readiness permits this specific publication script to change without
claiming that product source changed.

Discussion reconciliation identified a missing publication-script preflight:
deleting the main-owned wrapper could pass the path allowlist even though the
publisher would later fail closed. Readiness now requires that script to exist,
with a regression test. Metadata/documentation deletion is distinct from product
source deletion in the release instructions.

There are no new network destinations, credentials, public listeners or host
services. Local verification exercises the actual embedded identity probe and
the main-script selection/failure boundary. All 91 focused release, readiness,
CI-contract and publisher tests passed, along with lint, ShellCheck, actionlint
1.7.11, graph freshness and whitespace checks. Native and full-suite validation
remain on the declared OCI CI lane rather than the workstation pre-commit hook.
Required CI and a complete publication receipt must still be proved on the
resulting head; these local checks do not claim a published release, deployed
runtime or human ChatGPT acceptance.
