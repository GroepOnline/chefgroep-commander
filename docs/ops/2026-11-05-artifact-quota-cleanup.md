# Artifact storage quota cleanup — 2026-11-05

## Symptom

From ~05:51 UTC both commander CodeQL (`Archive SARIF artifact`) and
chefgroep-auth `release-verify` (`auth-release-*.tar.gz`) failed with:

    ##[error]Failed to CreateArtifact: Artifact storage quota has been hit.
    Unable to upload any new artifacts. Usage is recalculated every 6-12 hours.

The org-wide Actions artifact storage quota (free plan) was exhausted. The auth
`deploy` job never ran — it is downstream of `release-verify`.

## Root cause

323 artifacts / ~2.1 GB in `GroepOnline/chefgroep-commander` alone
(chefgroep-auth had 251 artifacts / ~12 MB; other org repos 0):

- ~110 `chefgroep-commander-<sha>-<arch>` per-commit release binaries (~18 MB
  each) accumulated from release-artifact verification builds.
- 197 `chefgroep-commander-<sha>` artifacts (~880 MB total) from a legacy
  workflow that no longer exists (Sept 2026 era).
- SARIF archives (`codeql-sarif-*`) are tiny (~2.4 MB total).

Current workflows already bound retention (binaries 7d, SARIF 14d, probes 14d,
publication-verification 30d; org policy: default 7d, max 400d). The bloat
predates/comes from the removed legacy workflow.

## Cleanup executed (261 artifacts, ~2.0 GB freed)

Authorized scope: delete re-run duplicates and binaries whose SHA has a GitHub
Release with verified downloadable assets; keep newest 2 unreleased binaries
per arch, all SARIF, and small probe/verification artifacts.

- 14 artifacts / ~219 MB — duplicates + released-SHA binaries (v0.3.6, v0.3.5
  verified against release assets incl. both arches + checksums).
- 247 artifacts / ~1,796 MB — unreleased binaries beyond newest-2-per-arch and
  legacy no-arch artifacts (kept newest 2 of that class too).

Remaining: 62 artifacts / ~98 MB (4 recent binaries, 2 recent legacy, SARIF,
probes). Deleted IDs, names, sizes, run IDs and kept exceptions are logged in
`cleanup-log` (session artifact; 261 entries).

## Structural state (verified)

- `release-artifact.yml` binary upload: `retention-days: 7` — published
  binaries land on GitHub Releases (v0.3.x verified: both arches + SHA256SUMS +
  plugin + release-image.json), so Actions copies are transient.
- `codeql.yml` SARIF archive: `retention-days: 14` — only SARIF persistence
  path while GHAS/Code Scanning entitlement is absent (upload: never).
- Org retention policy: default 7d, maximum 400d. No repo config can emit
  > 30d artifacts, so recurrence requires a new unbounded upload.

## Residual blockade

Quota usage recalculates every 6-12 h per the error message; uploads still
failed ~10 min after the last deletion. Affected until recalc:

- `chefgroep-auth` dev deploy (`release-verify` → `deploy` chain).
- `chefgroep-commander` CodeQL SARIF archival (both matrix jobs).

Re-run `gh run rerun <id> --failed` once recalc lands; verify the archive step
specifically — a successful `analyze` does not imply the SARIF was persisted.
