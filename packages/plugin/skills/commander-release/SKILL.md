---
name: commander-release
description: Verify Commander source, exact-head CI, immutable release provenance, installed runtime and authenticated ChatGPT acceptance as separate gates.
---

# Release acceptance

## Trigger

Use when verifying or completing a Commander release, installed runtime or authenticated ChatGPT acceptance.

## Do not use

Do not use a package build, fixture, preview artifact or loopback canary as evidence that production or ChatGPT acceptance is complete.

## Inputs

Require the connected product release procedure, exact candidate/main SHA, immutable artifact identities, approved deployment and a known rollback artifact.

## Procedure

1. Read the connected product's current release procedure and exact live identities.
   Keep these gates separate: source review, exact-head CI, merge to canonical main,
   immutable tag/release checksums and attestation, image digest, installed runtime,
   authenticated external /mcp canary, and ordinary ChatGPT conversation acceptance.
   A local test, package directory, image build or protocol canary proves only its own gate.

2. Never move an existing tag, substitute a preview artifact, rebuild between canary
   and stable, or deploy a PR head as a released main SHA. Verify version, source SHA,
   native target, sidecar checksum, inner SHA256SUMS and provenance before activation.
   Record an explicit rollback artifact. Use deployment-configured endpoints and
   installation roots; do not hardcode a workstation path or a guessed public domain.

## Pitfalls

Keep credentials out of arguments, manifests and evidence. A plugin contains no
credential or auth bypass. Production identity and human OIDC/consent/expiry proof
remain issuer-owned. Do not close ChatGPT acceptance based on Work/Codex, loopback,
widget fixtures or an unpublished submission. Record missing gates honestly.

## Evidence gate

For each gate, record its exact SHA or artifact identity, check result and observation time. Leave missing runtime or ordinary ChatGPT acceptance explicitly incomplete.

Use [verification references](references/verification.md) for source checks and the required runtime evidence.
