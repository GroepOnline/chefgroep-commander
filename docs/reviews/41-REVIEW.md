# PR #41 Review — Joep Agent — 2026-09-01

> Companion van GitHub-comment https://github.com/GroepOnline/chefgroep-commander/pull/41#issuecomment-5490432671.

## Verdict: MERGE-READY op externe APPROVE na (stacked op #16)

## 3 SDK/sdk-call fail-closed hardening fixes

1. **runtime.js**: SDK OTel env-keys (DAYTONA_OTEL_ENABLED / DAYTONA_EXPERIMENTAL_OTEL_ENABLED) worden fail-closed geblokkeerd vóór SDK-load. 32 nieuwe tests in runtime.test.mjs.
2. **daytona.js**: expliciete language=python in create() — geen SDK-default dependency. 1 nieuwe test in provider.test.mjs.
3. **grants.js**: release() drop't in-memory lease vóór helper-revoke; sweepOrphans() als retry-pad voor tokens waarvan revoke faalt. 86 nieuwe tests in command-grant-broker.test.mjs.

## Doc sync
- ADR-0009: SDK OTel-claim + autoStop/autoDelete/setTtl-combinatie + revoke-then-sweep-invariant.
- SECURITY.md: volledige alias-keten approved-host policy.

## Lokale verificatie
- npm test 431/431 pass (was 426 in #16)
- convergence-contract ok
- tests/targets/*.test.mjs alleen: 48 pass (was 43 in #16, +5)

## Merge-volgorde
1. #16 squash op main.
2. #41 rebase op nieuwe main.
3. #41 squash op main.
4. v0.1.1 bump + release.

## Compound-asset
- Werkboom: /home/chef/Pr review/wt-pr41
- Dossier: /home/chef/Pr review/41_pr16_review_fixes/REVIEW.md
- PR-comment: https://github.com/GroepOnline/chefgroep-commander/pull/41#issuecomment-5490432671

— Joep Agent