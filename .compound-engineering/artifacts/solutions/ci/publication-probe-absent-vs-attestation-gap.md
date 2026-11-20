---
title: nightly publication probe is red while v0.3.9 is unpublished; after publish the digest exists and attestation verify fails on the enterprise issuer
date: 2026-11-12
category: ci
module: release-publication
problem_type: ci-failure
component: workflows
severity: medium
applies_when:
  - Commander publication probe (read-only) is red on the nightly schedule with outcome missing for tag, release and all three GHCR manifests
  - Immutable runtime artifact fails in Verify published artifact and image provenance after the release and image already exist
tags:
  - publication-probe
  - attestation
  - ghcr
  - ci-failure
---

# Publication probe absence is not an attestation failure

Observed on `GroepOnline/chefgroep-commander`.

Five scheduled runs through 2026-11-12 11:02 UTC (`43205591919`, `43007496822`,
`42804964196`, `42609208854`, `42470798056`) recorded outcome `missing` for
`v0.3.9`: no git tag, no GitHub release, no `image-index` / `image-amd64` /
`image-arm64`, and no digest. That is Commander not having published `v0.3.9`
yet. It is not an opencodex publish failure.

Workflow dispatch `43210047574` then published `v0.3.9` and image digest
`sha256:9eee7867616e3b19f6f99dfb66ea753640570d5d5e729b0284cc5f6748a06d1b`.
`Verify published artifact and image provenance` failed because `gh attestation
verify` expected `https://token.actions.githubusercontent.com` and the
certificate issuer was `https://token.actions.githubusercontent.com/groepteam`.
The following probe `43212268072` kept that digest and marked the four
attestation checks `untrusted` with no reason.

- A scheduled run may exit 0 only when `release`, `image-index`, `image-amd64`
  and `image-arm64` are all `missing`. The receipt outcome stays `missing` and
  the log says the skip is not a pass. `workflow_dispatch` still fails on that
  absence.
- Once a release or image exists, `mismatch` and `untrusted` still fail. A
  missing digest or an issuer mismatch is named in the log and is not treated
  as absence.
- Do not copy `gh` stderr into the receipt. The issuer URLs are the only
  attestation detail that is safe to record.
- Accepting the enterprise issuer is a separate verification-policy change
  (`--cert-oidc-issuer`). This class does not weaken that check and does not
  republish.

Local preflight: `node --test tests/release/publication-probe.test.mjs tests/release/registry-auth.test.mjs`.
