# Publication source convergence — 2026-10-14

The integration branch preserves these independently existing PR heads:

- #189: `aa0d5cf40b2644fc6b8a65018edf62d5d463fe9d`;
- #193: `134372d5ccc4af197eeb96c3aede31e4c3529783`;
- #194: `761878ba851a4fe3d940e5755b1096fa08ea0304`.

They were combined on main `1adbbecae51f5a479222d239c3945b31918984c4`
without rewriting their branch refs. The publication helper and both native/MCP
image probes from #186 remain unchanged.

The combined review found that #189's narrower readiness paths rejected #194's
read-only probe and #193's root strategy document. Those three concrete
metadata/evidence paths and the runner README documenting that probe are added
to the exception. Regressions prove that the
immutable tag stays unchanged and unrelated GitHub scripts, unrelated workflows,
runtime changes and source renames still require a version bump.

#194's exact head passed its five unit tests but failed graph freshness for all
four generated outputs. Those outputs are regenerated from the integrated tests.
The collector now rejects malformed manifest shapes, interrupted commands,
invalid platform digests and extra architectures. Interrupted registry work
cannot be misclassified as authoritative absence.

Strategy now records #185/#186 as merged and uses the repository's actual
same-head code/security review rule. It does not invent an independent GitHub
approval. Runner documentation explicitly identifies the separate read-only
GitHub-hosted publication probe; canonical builds remain on OCI.

Local validation passed 56 focused readiness, publisher, registry, collector and
CI-contract tests, syntax lint, ShellCheck, actionlint 1.7.11, version sync,
convergence checks, graph freshness and whitespace checks. Canonical full Node,
minimum-Node, native, security, CodeQL and both reproducible artifact gates still
require the integration PR's exact-head CI. Local results do not replace them.

Security/egress assessment: the integration adds no product network destination,
fleet operation, public listener or write permission. The evidence workflow uses
read permissions on GitHub/GHCR and temporary registry credentials; it cannot
publish. Runtime bytes and the immutable `v0.3.0` tag remain unchanged. A green
source gate or publication probe proves neither vendor-off nor human connector
acceptance. Seven consecutive green nightly days remain future evidence in #190.
