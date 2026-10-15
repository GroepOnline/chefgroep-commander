# Commander ChatGPT readiness, 2026-10-15

## Scope and identity

Local source improvements on `weg54`, Git root
`/home/joep/chefgroep-commander`, branch `main`, base
`fe376abc00246ba83a08ca4e929960ede13e2f2e`, origin
`https://github.com/GroepOnline/chefgroep-commander.git`.
The 26 pre-existing staged v0.3.3 preparation files remain user-owned.
Validation below concerns the working-tree changes, not a new reviewed commit,
installed release, public endpoint or real ChatGPT conversation.

## Changes and evidence

- OAuth-enabled tool discovery advertises `securitySchemes` and the matching
  `_meta.securitySchemes` compatibility field. The read-only workspace inspector
  requests `commander:read`; mixed-action tools conservatively request both
  Commander scopes. Existing per-action admission still enforces authorization.
  Static-bearer-only discovery does not claim OAuth or unauthenticated access.
- The generated graph includes the portable plugin and its curated skill catalog.
  Catalog and skill text changes affect the graph fingerprint. Packaging edges
  do not claim installation, invocation or an authenticated client connection.
- Publication probing defaults to the root source version instead of a stale
  literal tag. Explicit canonical semver tag overrides remain supported; invalid
  versions and arbitrary refs fail closed. Publishing and runner policy are unchanged.
- Plugin packages retain all nine previous skills and add `commander-connect`.
  A generated README distinguishes client wiring from the gateway server and
  supplies authenticated connection/acceptance steps without embedded credentials.

| Scope                   | Command                                                                                                                                                            | Result                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| OAuth RED               | `node --test --test-name-pattern='discovery advertises\|static bearer discovery' tests/gateway/oauth.test.mjs`                                                     | Expected failure: `machine.run` had no `securitySchemes`; static-only characterization passed |
| OAuth + app GREEN       | `COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 node --test --test-reporter spec tests/gateway/oauth.test.mjs tests/gateway/app-surface.test.mjs` | 35 passed                                                                                     |
| Plugin graph RED        | `node --test --test-name-pattern='portable plugin skills' tests/ci/agent-graph.test.mjs`                                                                           | Expected failure: portable plugin node absent                                                 |
| Plugin graph GREEN      | `node scripts/generate-agent-graph.mjs && node --test --test-reporter spec tests/ci/agent-graph.test.mjs`                                                          | 6 passed                                                                                      |
| Publication tag RED     | `node --test tests/release/publication-probe.test.mjs`                                                                                                             | 5 passed, 3 failed before implementation                                                      |
| Publication tag GREEN   | `node --test tests/release/publication-probe.test.mjs`                                                                                                             | 8 passed                                                                                      |
| Plugin packaging RED    | `node --test tests/gateway/app-package.test.mjs`                                                                                                                   | 3 passed, 1 failed before the connection skill was added                                      |
| Final packaging + graph | `node --test --test-reporter spec tests/gateway/app-package.test.mjs tests/ci/agent-graph.test.mjs`                                                                | 10 passed                                                                                     |

The first broad `npm test` attempt failed four tests: two graph assertions raced
ongoing package edits, a source archive attempted to smudge a historical LFS video
whose remote object returned 404, and a release fixture exhausted the 2 GiB `/tmp`
tmpfs by copying nested package dependencies. The graph was regenerated after
all implementation workers completed. The rerun uses a fresh task-owned
`TMPDIR` on `/home/joep/tmp` plus `GIT_LFS_SKIP_SMUDGE=1`; no tests are disabled,
LFS configuration is not rewritten, and missing historical video publication
is not claimed repaired.

| Full Node gate | `TMPDIR=<task dir> GIT_LFS_SKIP_SMUDGE=1 COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test` | 1177 tests: 1176 pass, 0 fail, 1 skipped; convergence, standalone boundary and wiki-video checks passed |

The skipped test is the pre-existing suite-level skip, not a change introduced here.
The historical LFS video object remains absent from its remote; that publication gap
predates this work and is not claimed repaired.

## Security and deployment boundaries

No new network dependency, credential export, cloud resource, public listener,
service restart or auth bypass was introduced. Discovery metadata is not a
permission grant. Plugin packaging and graph generation are local operations.

The GoogleCloud inventory/runbook describes a separate private Cloud Run pilot,
not a Commander deployment. Those dated account records do not establish a
current Commander ingress. This source work needs no Google Cloud resources;
any later deployment still requires an explicit target, identity and cost gate.

Real ChatGPT acceptance still requires an approved HTTPS ingress, issuer-owned
login/consent, authenticated MCP discovery, an explicit device/workspace, scope
denial evidence and an ordinary ChatGPT conversation. Public submission also
requires the publisher/domain/privacy/support prerequisites in
`docs/CHATGPT-APP.md`. Tests do not close issue #55.

## Deviations

RED and GREEN were run separately but not committed separately: committing while
the user's 26 release-preparation files are staged risks mixing unrelated work.
No index reset, stash, commit or push was used. Specialist review agents failed
to launch because their configured model usage was exhausted; their absence is
not review approval.
