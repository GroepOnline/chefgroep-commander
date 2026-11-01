# Docs-sweep inventaris — docs/, wiki/, droid-wiki/ (2026-10-29)

**Status: inventaris-only.** Deze sweep legt vast wat er staat en welke signalen er op veroudering
of overlap wijzen. **Er is niets verwijderd, hernoemd of verplaatst.** De dispositielijst onderaan
is een voorstel; Joep beslist per onderdeel wat ermee gebeurt.

Bron: `main@c33e26d`, inventaris op 2026-10-29. Laatste-commit-datums via
`git log c33e26d -1 --format=%ci -- <pad>` (datum van de laatste commit die het pad raakt;
er zijn geen commits uitgesloten).

## Klassen en signalen

| Klasse                | Betekenis                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `current`             | Levende doc of bewust gedateerd bewijsrecord; geen misleidende "nu"-claims.                                                    |
| `mogelijk-verouderd`  | Bevat claims over actuele status die ouder zijn dan latere drift (releases v0.2.x → 0.3.4, lane-retirements, voltooide gates). |
| `superseded`          | Expliciet historisch verklaard of vervangen door een nieuwer artefact.                                                         |
| `duplicaat-kandidaat` | Zelfde onderwerp substantieel op meerdere plekken beschreven.                                                                  |

Signalen: `azure-spot` (afgebroken Azure Spot CI-lane), `aws` (chef-platform-aws-01, nu off-tailnet),
`vendor-dc` (vendor Desktop Commander runtime), `heavy-lane` (retired `heavy` runner-label),
`v0.2x-claim` (noemt v0.2.x terwijl package op 0.3.4 staat), `gedateerde-claim`, `overlap:*`,
`gegenereerde-snapshot` (droid-wiki, gegenereerd 2026-09-24 vanaf branch-commit `603dc02`).

## Aantallen

| Klasse              | Aantal  |
| ------------------- | ------- |
| current             | 198     |
| mogelijk-verouderd  | 64      |
| superseded          | 9       |
| duplicaat-kandidaat | 2       |
| **totaal**          | **273** |

Per map:

| Map                             | Bestanden |
| ------------------------------- | --------- |
| `docs/`                         | 26        |
| `docs/adr`                      | 24        |
| `docs/agents`                   | 2         |
| `docs/audit`                    | 129       |
| `docs/convergence`              | 1         |
| `docs/graph`                    | 4         |
| `docs/ops`                      | 6         |
| `docs/plans`                    | 7         |
| `docs/protocol`                 | 1         |
| `docs/releases`                 | 1         |
| `docs/residual-review-findings` | 1         |
| `docs/reviews`                  | 7         |
| `wiki/`                         | 18        |
| `droid-wiki/`                   | 46        |

## Inventaris per map

### `docs/` (26 bestanden)

| Bestand                                  | Onderwerp / doel                                          | Klasse             | Signalen                                                          | Laatste commit |
| ---------------------------------------- | --------------------------------------------------------- | ------------------ | ----------------------------------------------------------------- | -------------- |
| `docs/ALPHA-DELIVERY.md`                 | Operator alpha delivery contract                          | mogelijk-verouderd | gedateerde-claim                                                  | 2026-09-17     |
| `docs/ARCHITECTURE.md`                   | Architecture                                              | current            | vendor-dc                                                         | 2026-09-30     |
| `docs/CANARY.md`                         | First-party Commander canary                              | current            | vendor-dc                                                         | 2026-09-25     |
| `docs/CHATGPT-APP.md`                    | Commander in ChatGPT                                      | current            | —                                                                 | 2026-10-27     |
| `docs/CLOUD_AGENT.md`                    | Cursor Cloud Agent environment                            | current            | vendor-dc                                                         | 2026-09-30     |
| `docs/CONVERGENCE.md`                    | Commander convergence                                     | mogelijk-verouderd | vendor-dc; v0.2x-claim; gedateerde-claim                          | 2026-09-25     |
| `docs/CURSOR-CLOUD-PROMPT.md`            | Cursor Cloud execution prompt — Commander bootstrap       | superseded         | vendor-dc; v0.2x-claim                                            | 2026-08-23     |
| `docs/DEVIN.md`                          | Devin Desktop MCP setup                                   | current            | —                                                                 | 2026-10-17     |
| `docs/FLEET-VISIBILITY.md`               | Fleet visibility contract                                 | mogelijk-verouderd | vendor-dc; gedateerde-claim                                       | 2026-09-14     |
| `docs/FOUNDATION.md`                     | Foundation reconciliation                                 | current            | v0.2x-claim; heavy-lane; overlap:wiki/2026-09-19-Current-State.md | 2026-09-17     |
| `docs/MIGRATION.md`                      | Commander migration contract                              | mogelijk-verouderd | aws; vendor-dc; v0.2x-claim; gedateerde-claim                     | 2026-09-25     |
| `docs/OBSERVABILITY.md`                  | Observability                                             | current            | —                                                                 | 2026-10-01     |
| `docs/OPERATING-MODEL.md`                | Commander operating model                                 | current            | azure-spot; aws                                                   | 2026-09-25     |
| `docs/OPTIONAL-EXECUTION-ROUTES.md`      | Optional execution routes                                 | current            | —                                                                 | 2026-09-25     |
| `docs/PR-CI-ADMISSION.md`                | PR admission and CI routing                               | current            | heavy-lane                                                        | 2026-10-22     |
| `docs/RELEASE-PUBLICATION-PROBE.md`      | Read-only Commander publication probe (#187)              | current            | —                                                                 | 2026-10-15     |
| `docs/RELEASE.md`                        | Cutting a Commander release                               | current            | azure-spot; vendor-dc; v0.2x-claim                                | 2026-10-15     |
| `docs/ROADMAP.md`                        | Roadmap                                                   | mogelijk-verouderd | vendor-dc; v0.2x-claim; gedateerde-claim                          | 2026-09-14     |
| `docs/SECURITY.md`                       | Security model                                            | current            | vendor-dc                                                         | 2026-09-25     |
| `docs/SPACE-COMMAND-ADMISSION.md`        | SPACE command execution: opt-in admission                 | current            | —                                                                 | 2026-10-24     |
| `docs/UPSTREAM-BASELINE.md`              | Upstream baseline and donor policy                        | current            | vendor-dc; v0.2x-claim                                            | 2026-10-25     |
| `docs/VENDOR-REPLACEMENT-AND-ROLLOUT.md` | Vendor Desktop Commander Replacement and Platform Rollout | mogelijk-verouderd | aws; vendor-dc; v0.2x-claim; gedateerde-claim                     | 2026-09-17     |
| `docs/WORKSPACE.md`                      | Workspace layout                                          | current            | —                                                                 | 2026-10-14     |
| `docs/canary-parity.schema.json`         | schema-contract: canary parity.schema                     | current            | —                                                                 | 2026-09-06     |
| `docs/fleet-assignment.schema.json`      | schema-contract: fleet assignment.schema                  | current            | —                                                                 | 2026-08-30     |
| `docs/fleet-inventory.schema.json`       | schema-contract: fleet inventory.schema                   | current            | vendor-dc                                                         | 2026-09-14     |

### `docs/adr` (24 bestanden)

| Bestand                                                                   | Onderwerp / doel                                                                    | Klasse              | Signalen                                                        | Laatste commit |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------- | -------------- |
| `docs/adr/ADR-0001-protocol-daemon-gateway-mcp-facade.md`                 | ADR-0001: Commander is protocol + daemon + gateway; MCP is a facade                 | current             | vendor-dc                                                       | 2026-08-24     |
| `docs/adr/ADR-0002-stateless-gateway-device-local-state.md`               | ADR-0002: Gateway is stateless; durable state is device-local                       | current             | vendor-dc                                                       | 2026-08-29     |
| `docs/adr/ADR-0003-capability-security-not-regex.md`                      | ADR-0003: Capability-based security; regex blocking is not a sandbox                | current             | vendor-dc                                                       | 2026-08-24     |
| `docs/adr/ADR-0004-no-external-ripgrep.md`                                | ADR-0004: No external ripgrep executable in the end architecture                    | current             | vendor-dc                                                       | 2026-08-24     |
| `docs/adr/ADR-0005-chefshare-evidence-brain-semantic.md`                  | ADR-0005: ChefShare is evidence/snapshot plane; Brain is semantic/reference plane   | current             | —                                                               | 2026-09-17     |
| `docs/adr/ADR-0006-chatgpt-streamable-http-mcp.md`                        | ADR-0006: ChatGPT, Cursor, Codex and Kater share Streamable HTTP MCP on the gateway | current             | vendor-dc                                                       | 2026-09-25     |
| `docs/adr/ADR-0007-multiple-ingress-adapters.md`                          | ADR-0007: Multiple ingress adapters; OpenAI Secure MCP Tunnel is optional           | current             | vendor-dc                                                       | 2026-09-25     |
| `docs/adr/ADR-0008-screen-capture-through-desktop-authority.md`           | ADR-0008 — Screen capture through desktop authority                                 | current             | vendor-dc                                                       | 2026-08-29     |
| `docs/adr/ADR-0009-control-contract-v2.md`                                | ADR-0009: Control Contract v2 — Request Identity and Idempotency                    | duplicaat-kandidaat | nummering-collision met ADR-0009-sandbox-provider-target-fabric | 2026-08-31     |
| `docs/adr/ADR-0009-sandbox-provider-target-fabric.md`                     | ADR-0009 — Provider-neutral ephemeral targets                                       | duplicaat-kandidaat | nummering-collision met ADR-0009-control-contract-v2            | 2026-09-01     |
| `docs/adr/ADR-0010-standalone-core-extension-boundary.md`                 | ADR-0010: Standalone core and extension boundary                                    | current             | —                                                               | 2026-09-25     |
| `docs/adr/ADR-0011-async-verification-and-bounded-speculation.md`         | ADR-0011: Async verification and bounded speculative execution                      | current             | —                                                               | 2026-09-06     |
| `docs/adr/ADR-0012-daytona-browser-desktop-profile.md`                    | ADR-0012 — Daytona browser desktop profile                                          | current             | —                                                               | 2026-09-09     |
| `docs/adr/ADR-0013-chatgpt-app-surface.md`                                | ADR-0013: Optional ChatGPT MCP App surface                                          | current             | —                                                               | 2026-09-11     |
| `docs/adr/ADR-0014-isolated-ci-artifact-smoke.md`                         | ADR-0014: Isolated CI artifact smoke builds                                         | current             | aws; heavy-lane                                                 | 2026-09-11     |
| `docs/adr/ADR-0015-optional-oauth-introspection.md`                       | ADR-0015: Optional OAuth introspection at the gateway                               | current             | —                                                               | 2026-09-25     |
| `docs/adr/ADR-0016-authenticate-screenshot-hops-before-remote-forward.md` | ADR-0016: Authenticate screenshot hops before remote forward                        | current             | —                                                               | 2026-09-14     |
| `docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md`      | ADR-0017: Device enrollment by keypair pairing and signed execution leases          | current             | aws; v0.2x-claim                                                | 2026-09-14     |
| `docs/adr/ADR-0018-opt-in-gateway-observability.md`                       | ADR-0018: Opt-in, privacy-bounded gateway observability                             | current             | —                                                               | 2026-09-16     |
| `docs/adr/ADR-0019-cross-built-aarch64-release.md`                        | ADR-0019: Cross-built aarch64 release artifacts                                     | current             | azure-spot; aws                                                 | 2026-09-25     |
| `docs/adr/ADR-0020-connect-ui-and-operator-dashboard.md`                  | ADR-0020: Connect pages and a read-only operator dashboard on the gateway           | current             | —                                                               | 2026-09-25     |
| `docs/adr/ADR-0021-component-operator-surface.md`                         | ADR-0021: Component-owned operator surface                                          | current             | —                                                               | 2026-09-25     |
| `docs/adr/ADR-0022-bc-edge-rootless-publisher.md`                         | ADR-0022: Rootless release publisher on BC edge                                     | current             | azure-spot; vendor-dc                                           | 2026-10-12     |
| `docs/adr/ADR-0023-space-cua-computer.md`                                 | ADR-0023: Opt-in SPACE sandboxes with independent Cua computer-use extension        | current             | —                                                               | 2026-10-17     |

### `docs/agents` (2 bestanden)

| Bestand                        | Onderwerp / doel     | Klasse  | Signalen | Laatste commit |
| ------------------------------ | -------------------- | ------- | -------- | -------------- |
| `docs/agents/domain.md`        | Domain Documentation | current | —        | 2026-08-31     |
| `docs/agents/issue-tracker.md` | Issue Tracker        | current | —        | 2026-08-31     |

### `docs/audit` (129 bestanden)

| Bestand                                                                                       | Onderwerp / doel                                                              | Klasse  | Signalen                                                                  | Laatste commit |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------- | -------------- |
| `docs/audit/2026-09-11-v0.2.2-canary-receipts.json`                                           | evidence/receipt: 2026 09 11 v0.2.2 canary receipts                           | current | v0.2x-claim                                                               | 2026-09-11     |
| `docs/audit/2026-09-11-v0.2.2-real-agent-canary.json`                                         | evidence/receipt: 2026 09 11 v0.2.2 real agent canary                         | current | v0.2x-claim                                                               | 2026-09-11     |
| `docs/audit/2026-09-11-v0.2.2-real-agent-canary.md`                                           | Real installed-agent canary — 2026-09-11                                      | current | v0.2x-claim                                                               | 2026-09-11     |
| `docs/audit/2026-09-14-retirement-workloads/README.md`                                        | Logical vendor workloads and first checkpoint, 2026-09-14                     | current | aws; v0.2x-claim                                                          | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/aws-checkpoint-cancel-reconstruct-v2.json`        | evidence/receipt: aws checkpoint cancel reconstruct v2                        | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/aws-checkpoint-cancel-reconstruct-v2.mjs`         | evidence/receipt: aws checkpoint cancel reconstruct v2                        | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/aws-git-cancellation.json`                        | evidence/receipt: aws git cancellation                                        | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/aws-git-checkpoint-first-party-verified.json`     | evidence/receipt: aws git checkpoint first party verified                     | current | —                                                                         | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/aws-git-checkpoint.json`                          | evidence/receipt: aws git checkpoint                                          | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/aws-scanner-checkpoint.json`                      | evidence/receipt: aws scanner checkpoint                                      | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/aws-scanner-disposition.json`                     | evidence/receipt: aws scanner disposition                                     | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/closure-preservation.json`                        | evidence/receipt: closure preservation                                        | current | aws; vendor-dc                                                            | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/cloudflared-continuity.json`                      | evidence/receipt: cloudflared continuity                                      | current | —                                                                         | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/copilot-disposition.json`                         | evidence/receipt: copilot disposition                                         | current | —                                                                         | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/fleet-inventory.json`                             | evidence/receipt: fleet inventory                                             | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/jan-disposable-native-herdr-reconnect-v2.json`    | evidence/receipt: jan disposable native herdr reconnect v2                    | current | v0.2x-claim                                                               | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/jan-disposition-decision.json`                    | evidence/receipt: jan disposition decision                                    | current | —                                                                         | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/manifest.json`                                    | evidence/receipt: manifest                                                    | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/post-disposition-preservation.json`               | evidence/receipt: post disposition preservation                               | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/preview-owner.json`                               | evidence/receipt: preview owner                                               | current | vendor-dc                                                                 | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/preview-protection-decision.json`                 | evidence/receipt: preview protection decision                                 | current | —                                                                         | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/qualified-cancellation-disposable-v2.json`        | evidence/receipt: qualified cancellation disposable v2                        | current | —                                                                         | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/retirement-workloads.json`                        | evidence/receipt: retirement workloads                                        | current | aws                                                                       | 2026-09-15     |
| `docs/audit/2026-09-14-retirement-workloads/run-jan-disposable-native-herdr-reconnect-v2.mjs` | evidence/receipt: run jan disposable native herdr reconnect v2                | current | v0.2x-claim                                                               | 2026-09-15     |
| `docs/audit/2026-09-14-v0.2.2-after-actual-rollback-canary.json`                              | evidence/receipt: 2026 09 14 v0.2.2 after actual rollback canary              | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-after-actual-rollback-two-host.json`                            | evidence/receipt: 2026 09 14 v0.2.2 after actual rollback two host            | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-aws-after-actual-rollback-runtime-receipt.json`                 | evidence/receipt: 2026 09 14 v0.2.2 aws after actual rollback runtime receipt | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-aws-install-receipt.json`                                       | evidence/receipt: 2026 09 14 v0.2.2 aws install receipt                       | current | —                                                                         | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-aws-preupgrade-runtime-receipt.json`                            | evidence/receipt: 2026 09 14 v0.2.2 aws preupgrade runtime receipt            | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-jan-after-actual-rollback-runtime-receipt.json`                 | evidence/receipt: 2026 09 14 v0.2.2 jan after actual rollback runtime receipt | current | vendor-dc; v0.2x-claim                                                    | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-jan-canary.json`                                                | evidence/receipt: 2026 09 14 v0.2.2 jan canary                                | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-jan-preupgrade-runtime-receipt.json`                            | evidence/receipt: 2026 09 14 v0.2.2 jan preupgrade runtime receipt            | current | vendor-dc; v0.2x-claim                                                    | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-jan-receipt.json`                                               | evidence/receipt: 2026 09 14 v0.2.2 jan receipt                               | current | —                                                                         | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-jan-rollback-baseline.md`                                       | v0.2.2 remote rollback baseline on jan — 2026-09-14                           | current | aws; v0.2x-claim                                                          | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.2-two-host-authenticated-receipt.json`                            | evidence/receipt: 2026 09 14 v0.2.2 two host authenticated receipt            | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-after-restart-canary.json`                                      | evidence/receipt: 2026 09 14 v0.2.3 after restart canary                      | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-aws-before-rollback-runtime-receipt.json`                       | evidence/receipt: 2026 09 14 v0.2.3 aws before rollback runtime receipt       | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-aws-final-runtime-receipt.json`                                 | evidence/receipt: 2026 09 14 v0.2.3 aws final runtime receipt                 | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-aws-install-transition.json`                                    | evidence/receipt: 2026 09 14 v0.2.3 aws install transition                    | current | aws; v0.2x-claim                                                          | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-aws-restored-transition-failed.json`                            | evidence/receipt: 2026 09 14 v0.2.3 aws restored transition failed            | current | aws; v0.2x-claim                                                          | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-aws-restored-transition-retry.json`                             | evidence/receipt: 2026 09 14 v0.2.3 aws restored transition retry             | current | aws; v0.2x-claim                                                          | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-aws-reuse-metadata-performance.json`                            | evidence/receipt: 2026 09 14 v0.2.3 aws reuse metadata performance            | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-aws-rollback-to-v022-transition.json`                           | evidence/receipt: 2026 09 14 v0.2.3 aws rollback to v022 transition           | current | aws; v0.2x-claim                                                          | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-canary-and-rollback.md`                                         | v0.2.3 canary deployment and actual rollback, 2026-09-14                      | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-final-canary.json`                                              | evidence/receipt: 2026 09 14 v0.2.3 final canary                              | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-final-inventory.json`                                           | evidence/receipt: 2026 09 14 v0.2.3 final inventory                           | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-final-two-host-authenticated-receipt.json`                      | evidence/receipt: 2026 09 14 v0.2.3 final two host authenticated receipt      | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-jan-before-rollback-runtime-receipt.json`                       | evidence/receipt: 2026 09 14 v0.2.3 jan before rollback runtime receipt       | current | vendor-dc; v0.2x-claim                                                    | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-jan-final-runtime-receipt.json`                                 | evidence/receipt: 2026 09 14 v0.2.3 jan final runtime receipt                 | current | vendor-dc; v0.2x-claim                                                    | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-jan-install-transition.json`                                    | evidence/receipt: 2026 09 14 v0.2.3 jan install transition                    | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-jan-restored-transition.json`                                   | evidence/receipt: 2026 09 14 v0.2.3 jan restored transition                   | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-jan-rollback-to-v022-transition.json`                           | evidence/receipt: 2026 09 14 v0.2.3 jan rollback to v022 transition           | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-published-artifact-verification.json`                           | evidence/receipt: 2026 09 14 v0.2.3 published artifact verification           | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-release-metadata.json`                                          | evidence/receipt: 2026 09 14 v0.2.3 release metadata                          | current | v0.2x-claim                                                               | 2026-09-14     |
| `docs/audit/2026-09-14-v0.2.3-two-host-authenticated-receipt.json`                            | evidence/receipt: 2026 09 14 v0.2.3 two host authenticated receipt            | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/README.md`                                             | Vendor ancestor preservation, 2026-09-14                                      | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/aws-stdio-edges.json`                                  | evidence/receipt: aws stdio edges                                             | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/disposable-ancestor.py`                                | evidence/receipt: disposable ancestor                                         | current | vendor-dc; v0.2x-claim                                                    | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/disposable-detach.json`                                | evidence/receipt: disposable detach                                           | current | vendor-dc                                                                 | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/disposable-unprepared-lifecycle.json`                  | evidence/receipt: disposable unprepared lifecycle                             | current | —                                                                         | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/disposable-unprepared.json`                            | evidence/receipt: disposable unprepared                                       | current | vendor-dc                                                                 | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/fleet-inventory.json`                                  | evidence/receipt: fleet inventory                                             | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/fleet-probes.json`                                     | evidence/receipt: fleet probes                                                | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/jan-stdio-edges.json`                                  | evidence/receipt: jan stdio edges                                             | current | —                                                                         | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/manifest.json`                                         | evidence/receipt: manifest                                                    | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/preservation.json`                                     | evidence/receipt: preservation                                                | current | aws; vendor-dc                                                            | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-ancestor/retirement-eligibility.json`                           | evidence/receipt: retirement eligibility                                      | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-recovery-fleet.json`                                            | evidence/receipt: 2026 09 14 vendor recovery fleet                            | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-recovery-gate.md`                                               | Vendor recovery gate, 2026-09-14                                              | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-recovery-herdr.json`                                            | evidence/receipt: 2026 09 14 vendor recovery herdr                            | current | —                                                                         | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-recovery-manifest.json`                                         | evidence/receipt: 2026 09 14 vendor recovery manifest                         | current | aws                                                                       | 2026-09-14     |
| `docs/audit/2026-09-14-vendor-recovery-native.json`                                           | evidence/receipt: 2026 09 14 vendor recovery native                           | current | —                                                                         | 2026-09-14     |
| `docs/audit/2026-09-15-authenticated-alpha/README.md`                                         | Isolated authenticated alpha                                                  | current | aws; v0.2x-claim                                                          | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/alpha-acceptance.json`                             | evidence/receipt: alpha acceptance                                            | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/auth-resource-registration.json`                   | evidence/receipt: auth resource registration                                  | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/auth-target-registry-receipt.json`                 | evidence/receipt: auth target registry receipt                                | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/boot-enablement.json`                              | evidence/receipt: boot enablement                                             | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/copilot-help.json`                                 | evidence/receipt: copilot help                                                | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/copilot-session-metadata.json`                     | evidence/receipt: copilot session metadata                                    | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/current-governance.json`                           | evidence/receipt: current governance                                          | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/dns-activation.json`                               | evidence/receipt: dns activation                                              | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/edge-activation.json`                              | evidence/receipt: edge activation                                             | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/edge-protection-preserved.json`                    | evidence/receipt: edge protection preserved                                   | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/manifest.json`                                     | evidence/receipt: manifest                                                    | current | aws                                                                       | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/probe-alpha-restart.py`                            | evidence/receipt: probe alpha restart                                         | current | aws                                                                       | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/protected-workload-preservation.json`              | evidence/receipt: protected workload preservation                             | current | aws; v0.2x-claim                                                          | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/provision-alpha-workspace.py`                      | evidence/receipt: provision alpha workspace                                   | current | aws                                                                       | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/public-ingress-first-attempt.json`                 | evidence/receipt: public ingress first attempt                                | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/public-ingress-verification.json`                  | evidence/receipt: public ingress verification                                 | current | v0.2x-claim                                                               | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/relay-boot-activation.json`                        | evidence/receipt: relay boot activation                                       | current | aws                                                                       | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/restart-receipt.json`                              | evidence/receipt: restart receipt                                             | current | v0.2x-claim                                                               | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/routing-installation.json`                         | evidence/receipt: routing installation                                        | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/stage-alpha-runtime.py`                            | evidence/receipt: stage alpha runtime                                         | current | aws; vendor-dc; v0.2x-claim                                               | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/stage-receipt.json`                                | evidence/receipt: stage receipt                                               | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/workspace-first-attempt.json`                      | evidence/receipt: workspace first attempt                                     | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-15-authenticated-alpha/workspace-receipt.json`                            | evidence/receipt: workspace receipt                                           | current | —                                                                         | 2026-09-17     |
| `docs/audit/2026-09-17-local-preparation-baseline.md`                                         | CHE-199 historical local preparation baseline                                 | current | aws                                                                       | 2026-09-30     |
| `docs/audit/2026-09-19-provenance-forensics.json`                                             | evidence/receipt: 2026 09 19 provenance forensics                             | current | vendor-dc; v0.2x-claim                                                    | 2026-09-25     |
| `docs/audit/2026-09-26-phase-2-recovery-verification.md`                                      | Phase 2 recovery verification                                                 | current | —                                                                         | 2026-09-30     |
| `docs/audit/2026-09-27-operator-release-recovery.md`                                          | Operator and release recovery evidence                                        | current | v0.2x-claim                                                               | 2026-09-30     |
| `docs/audit/2026-09-27-pr135-security-recovery.md`                                            | PR #135 security recovery                                                     | current | —                                                                         | 2026-09-30     |
| `docs/audit/2026-10-11-release-consolidation.md`                                              | Commander release consolidation — 2026-10-11                                  | current | azure-spot; vendor-dc; v0.2x-claim                                        | 2026-10-12     |
| `docs/audit/2026-10-13-publication-repair.md`                                                 | Commander publication repair — 2026-10-13                                     | current | —                                                                         | 2026-10-14     |
| `docs/audit/2026-10-14-mcp-autoresearch.md`                                                   | MCP Origin/Host autoresearch — 2026-10-14                                     | current | —                                                                         | 2026-10-14     |
| `docs/audit/2026-10-14-mcp-origin-hardening.md`                                               | MCP browser Origin / DNS-rebinding guard (2026-10-14)                         | current | —                                                                         | 2026-10-14     |
| `docs/audit/2026-10-14-publication-convergence.md`                                            | Publication source convergence — 2026-10-14                                   | current | —                                                                         | 2026-10-14     |
| `docs/audit/2026-10-17-autoresearch-guards.json`                                              | evidence/receipt: 2026 10 17 autoresearch guards                              | current | —                                                                         | 2026-10-17     |
| `docs/audit/2026-10-17-devin-mcp-autoresearch.md`                                             | Devin Next, MCP and autoresearch audit — 2026-10-17                           | current | azure-spot; vendor-dc                                                     | 2026-10-17     |
| `docs/audit/2026-10-23-fleet-canary-readiness.md`                                             | Fleet canary readiness — read-only inventory                                  | current | aws; vendor-dc; v0.2x-claim; heavy-lane                                   | 2026-10-27     |
| `docs/audit/BASELINE.md`                                                                      | CHE-161 baseline                                                              | current | vendor-dc; v0.2x-claim                                                    | 2026-08-24     |
| `docs/audit/CHE-162-STRIP.md`                                                                 | CHE-162 strip manifest                                                        | current | vendor-dc; v0.2x-claim                                                    | 2026-08-24     |
| `docs/audit/CHE-163-PROTOCOL.md`                                                              | CHE-163 protocol evidence                                                     | current | vendor-dc                                                                 | 2026-08-24     |
| `docs/audit/CHE-164-PTY.md`                                                                   | CHE-164 PTY / job supervisor evidence                                         | current | vendor-dc                                                                 | 2026-08-27     |
| `docs/audit/CHE-165-FILES.md`                                                                 | CHE-165 files evidence                                                        | current | vendor-dc                                                                 | 2026-09-14     |
| `docs/audit/CHE-166-POLICY.md`                                                                | CHE-166 capability policy evidence                                            | current | vendor-dc                                                                 | 2026-08-25     |
| `docs/audit/CHE-167-CHATGPT-HTTP.md`                                                          | CHE-167 ChatGPT Streamable HTTP (loopback contract)                           | current | vendor-dc                                                                 | 2026-08-29     |
| `docs/audit/CHE-203-NATIVE-PROCESS.md`                                                        | CHE-203 native process ownership evidence                                     | current | aws; vendor-dc                                                            | 2026-08-28     |
| `docs/audit/CHE-213-NATIVE-SEARCH.md`                                                         | CHE-213 native embedded search evidence                                       | current | aws; vendor-dc                                                            | 2026-08-30     |
| `docs/audit/CHE-214-RUNTIME-HEALTH.md`                                                        | CHE-214 runtime health and cutover diagnostics                                | current | vendor-dc                                                                 | 2026-08-31     |
| `docs/audit/CHE-215-NATIVE-ARTIFACTS.md`                                                      | CHE-215 platform-native immutable artifacts                                   | current | heavy-lane                                                                | 2026-08-30     |
| `docs/audit/COMPONENT-INVENTORY.md`                                                           | Component inventory — Desktop Commander 0.2.47                                | current | vendor-dc; v0.2x-claim; overlap:wiki/2026-09-19-Code-Provenance.md        | 2026-08-24     |
| `docs/audit/EGRESS.md`                                                                        | Egress map — Desktop Commander 0.2.47                                         | current | vendor-dc; v0.2x-claim                                                    | 2026-08-24     |
| `docs/audit/INGRESS-ADAPTERS-RECON.md`                                                        | Recon — optional OpenAI Secure MCP Tunnel ingress (docs + pin)                | current | vendor-dc                                                                 | 2026-08-29     |
| `docs/audit/OPENAI-TUNNEL-CLIENT-PIN.md`                                                      | OpenAI tunnel-client pin — v0.0.13                                            | current | vendor-dc                                                                 | 2026-08-29     |
| `docs/audit/PRIVACY-FORK-DIFF.md`                                                             | Privacy fork diff — `delano/DesktopCommanderMCP-with-privacy`                 | current | vendor-dc; v0.2x-claim                                                    | 2026-08-24     |
| `docs/audit/REMOVAL-MANIFEST.json`                                                            | evidence/receipt: REMOVAL MANIFEST                                            | current | vendor-dc; v0.2x-claim                                                    | 2026-08-24     |
| `docs/audit/SECURITY-FINDINGS.md`                                                             | Security findings — donor 0.2.47                                              | current | vendor-dc; v0.2x-claim; overlap:wiki/2026-09-19-Execution-and-Security.md | 2026-08-30     |
| `docs/audit/UPSTREAM-PIN.md`                                                                  | Upstream pin — Desktop Commander 0.2.47                                       | current | vendor-dc; v0.2x-claim; overlap:wiki/2026-09-19-Code-Provenance.md        | 2026-08-24     |
| `docs/audit/egress-scan.json`                                                                 | evidence/receipt: egress scan                                                 | current | vendor-dc; v0.2x-claim                                                    | 2026-09-01     |

### `docs/convergence` (1 bestand)

| Bestand                                       | Onderwerp / doel      | Klasse  | Signalen | Laatste commit |
| --------------------------------------------- | --------------------- | ------- | -------- | -------------- |
| `docs/convergence/legacy-chef-commander.json` | legacy chef commander | current | —        | 2026-08-25     |

### `docs/graph` (4 bestanden)

| Bestand                       | Onderwerp / doel                                             | Klasse  | Signalen | Laatste commit |
| ----------------------------- | ------------------------------------------------------------ | ------- | -------- | -------------- |
| `docs/graph/README.md`        | Commander source graph: agent guide and operational contract | current | —        | 2026-10-17     |
| `docs/graph/agent-graph.dot`  | generated: agent graph                                       | current | —        | 2026-10-27     |
| `docs/graph/agent-graph.html` | generated: agent graph                                       | current | —        | 2026-10-27     |
| `docs/graph/agent-graph.json` | generated: agent graph                                       | current | —        | 2026-10-27     |

### `docs/ops` (6 bestanden)

| Bestand                                         | Onderwerp / doel                                                         | Klasse  | Signalen                    | Laatste commit |
| ----------------------------------------------- | ------------------------------------------------------------------------ | ------- | --------------------------- | -------------- |
| `docs/ops/2026-09-22-recovery.md`               | Commander recovery, 2026-09-22                                           | current | aws; vendor-dc; v0.2x-claim | 2026-09-25     |
| `docs/ops/2026-09-26-runner-trust-audit.md`     | Commander runner trust audit and recovery design — 2026-09-26            | current | azure-spot; heavy-lane      | 2026-10-01     |
| `docs/ops/2026-09-30-consolidation-ledger.md`   | Commander consolidation ledger — 2026-09-30                              | current | azure-spot; v0.2x-claim     | 2026-09-30     |
| `docs/ops/2026-10-14-worktree-branch-review.md` | Worktree and branch review — 2026-10-14                                  | current | —                           | 2026-10-14     |
| `docs/ops/2026-10-17-remote-mcp-oauth.md`       | Commander remote MCP — Cloudflare + ChefGroep Auth JWT (17 October 2026) | current | vendor-dc; v0.2x-claim      | 2026-10-17     |
| `docs/ops/chefgroep-auth-commander-resource.md` | Register Commander with ChefGroep Auth                                   | current | —                           | 2026-10-27     |

### `docs/plans` (7 bestanden)

| Bestand                                                         | Onderwerp / doel                              | Klasse             | Signalen                                      | Laatste commit |
| --------------------------------------------------------------- | --------------------------------------------- | ------------------ | --------------------------------------------- | -------------- |
| `docs/plans/2026-08-28-001-feat-ce-overlay-alignment-plan.md`   | Compound Engineering Overlay Alignment - Plan | mogelijk-verouderd | vendor-dc; gedateerde-claim                   | 2026-08-29     |
| `docs/plans/2026-08-28-001-fix-screenshot-p2-hardening-plan.md` | Screenshot P2 hardening - Plan                | mogelijk-verouderd | vendor-dc; gedateerde-claim                   | 2026-09-25     |
| `docs/plans/2026-08-28-002-fix-screenshot-p3-residual-plan.md`  | Screenshot P3 residual hardening - Plan       | mogelijk-verouderd | vendor-dc; heavy-lane; gedateerde-claim       | 2026-08-29     |
| `docs/plans/2026-09-05-001-v0.2.0-cutover-plan.md`              | v0.2.0 cutover follow-up plan                 | mogelijk-verouderd | vendor-dc; v0.2x-claim; gedateerde-claim      | 2026-09-06     |
| `docs/plans/2026-09-13-001-v0.2.3-cutover-plan.md`              | v0.2.3 release and cutover plan               | mogelijk-verouderd | aws; vendor-dc; v0.2x-claim; gedateerde-claim | 2026-09-14     |
| `docs/plans/2026-09-17-che-199-vendor-off-execution.md`         | CHE-199 vendor-off canary procedure           | mogelijk-verouderd | aws; v0.2x-claim; gedateerde-claim            | 2026-09-30     |
| `docs/plans/2026-10-23-001-commander-delivery-plan.md`          | Commander delivery plan — P0 through P6       | current            | vendor-dc                                     | 2026-10-23     |

### `docs/protocol` (1 bestand)

| Bestand               | Onderwerp / doel      | Klasse  | Signalen  | Laatste commit |
| --------------------- | --------------------- | ------- | --------- | -------------- |
| `docs/protocol/v1.md` | Commander protocol v1 | current | vendor-dc | 2026-10-12     |

### `docs/releases` (1 bestand)

| Bestand                      | Onderwerp / doel         | Klasse     | Signalen    | Laatste commit |
| ---------------------------- | ------------------------ | ---------- | ----------- | -------------- |
| `docs/releases/v0.2.0-rc.md` | v0.2.0 release candidate | superseded | v0.2x-claim | 2026-09-09     |

### `docs/residual-review-findings` (1 bestand)

| Bestand                                                                                                      | Onderwerp / doel         | Klasse  | Signalen | Laatste commit |
| ------------------------------------------------------------------------------------------------------------ | ------------------------ | ------- | -------- | -------------- |
| `docs/residual-review-findings/joep12-che-202-commander-screen-capture-first-party-waylandx11-screenshot.md` | Residual Review Findings | current | —        | 2026-08-29     |

### `docs/reviews` (7 bestanden)

| Bestand                                        | Onderwerp / doel                        | Klasse  | Signalen  | Laatste commit |
| ---------------------------------------------- | --------------------------------------- | ------- | --------- | -------------- |
| `docs/reviews/16-REVIEW.md`                    | PR #16 Review — Joep Agent — 2026-09-01 | current | —         | 2026-09-01     |
| `docs/reviews/2026-10-15-chatgpt-readiness.md` | Commander ChatGPT readiness, 2026-10-15 | current | vendor-dc | 2026-10-15     |
| `docs/reviews/33-REVIEW.md`                    | PR #33 Review — Joep Agent — 2026-09-01 | current | —         | 2026-09-01     |
| `docs/reviews/38-REVIEW.md`                    | PR #38 Review — Joep Agent — 2026-09-01 | current | —         | 2026-09-01     |
| `docs/reviews/40-REVIEW.md`                    | PR #40 Review — Joep Agent — 2026-09-01 | current | —         | 2026-09-01     |
| `docs/reviews/41-REVIEW.md`                    | PR #41 Review — Joep Agent — 2026-09-01 | current | —         | 2026-09-01     |
| `docs/reviews/42-REVIEW.md`                    | PR #42 Review — Joep Agent — 2026-09-01 | current | —         | 2026-09-01     |

### `wiki/` (18 bestanden)

| Bestand                                     | Onderwerp / doel                                                    | Klasse             | Signalen                                                                                                     | Laatste commit |
| ------------------------------------------- | ------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------ | -------------- |
| `wiki/2026-09-19-Architecture-Atlas.md`     | Architecture atlas: code ownership, APIs, contracts and boundaries  | mogelijk-verouderd | aws; gedateerde-claim; overlap:docs/ARCHITECTURE.md                                                          | 2026-09-25     |
| `wiki/2026-09-19-Code-Provenance.md`        | Desktop Commander code provenance: exact-source audit               | mogelijk-verouderd | aws; vendor-dc; v0.2x-claim; gedateerde-claim; overlap:docs/UPSTREAM-BASELINE.md, docs/audit/UPSTREAM-PIN.md | 2026-09-25     |
| `wiki/2026-09-19-Current-State.md`          | Current truth: source, releases, deployments and acceptance         | mogelijk-verouderd | aws; vendor-dc; v0.2x-claim; gedateerde-claim; overlap:docs/CONVERGENCE.md, docs/FOUNDATION.md               | 2026-09-25     |
| `wiki/2026-09-19-Evidence-Ledger.md`        | Evidence ledger, contradictions and reproducibility                 | mogelijk-verouderd | aws; vendor-dc; v0.2x-claim; gedateerde-claim                                                                | 2026-09-25     |
| `wiki/2026-09-19-Execution-and-Security.md` | Execution, security and failure-state anatomy                       | mogelijk-verouderd | aws; gedateerde-claim; overlap:docs/SECURITY.md                                                              | 2026-09-25     |
| `wiki/2026-09-19-Operations-and-Roadmap.md` | Operations, release gates and roadmap with actual acceptance states | mogelijk-verouderd | aws; vendor-dc; v0.2x-claim; gedateerde-claim; overlap:docs/ROADMAP.md                                       | 2026-09-25     |
| `wiki/2026-09-19-Research-Index.md`         | Chef Commander: audited DeepWiki, 19 September 2026                 | mogelijk-verouderd | aws; vendor-dc; gedateerde-claim                                                                             | 2026-09-25     |
| `wiki/Agent-Graph.md`                       | Generated agent, tool and CI graph                                  | current            | —                                                                                                            | 2026-10-27     |
| `wiki/Code-Graph-2026-09-09-Archive.md`     | Code graph                                                          | superseded         | —                                                                                                            | 2026-09-25     |
| `wiki/Code-Graph.md`                        | Generated code graph                                                | current            | —                                                                                                            | 2026-10-27     |
| `wiki/Design-Rationale.md`                  | Design rationale and trade-offs                                     | superseded         | overlap:docs/adr/*                                                                                           | 2026-09-11     |
| `wiki/Execution-Lifecycle.md`               | Execution lifecycle                                                 | superseded         | overlap:docs/protocol/v1.md, docs/ARCHITECTURE.md                                                            | 2026-09-11     |
| `wiki/Home.md`                              | ChefGroep Commander Wiki                                            | current            | vendor-dc; v0.2x-claim                                                                                       | 2026-09-25     |
| `wiki/Improvement-Plan.md`                  | Improvement plan                                                    | superseded         | v0.2x-claim; overlap:docs/ROADMAP.md                                                                         | 2026-09-11     |
| `wiki/Operations-and-Evidence.md`           | Operations and evidence                                             | superseded         | v0.2x-claim; overlap:docs/OPERATING-MODEL.md, docs/audit/                                                    | 2026-09-11     |
| `wiki/Security-and-Policy.md`               | Security and policy                                                 | superseded         | overlap:docs/SECURITY.md                                                                                     | 2026-09-11     |
| `wiki/System-Architecture.md`               | System architecture                                                 | superseded         | overlap:docs/ARCHITECTURE.md                                                                                 | 2026-09-11     |
| `wiki/_Sidebar.md`                          | Sidebar.md                                                          | current            | vendor-dc                                                                                                    | 2026-09-25     |

### `droid-wiki/` (46 bestanden)

| Bestand                                              | Onderwerp / doel         | Klasse             | Signalen                                                                                                                      | Laatste commit |
| ---------------------------------------------------- | ------------------------ | ------------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `droid-wiki/.wiki-meta.json`                         | generator-metadata       | current            | —                                                                                                                             | 2026-10-14     |
| `droid-wiki/api.md`                                  | API                      | mogelijk-verouderd | overlap:docs/protocol/v1.md; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                            | 2026-10-14     |
| `droid-wiki/background/decisions.md`                 | Decisions                | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/background/index.md`                     | Background               | mogelijk-verouderd | vendor-dc; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                              | 2026-10-14     |
| `droid-wiki/background/migration.md`                 | Migration                | mogelijk-verouderd | vendor-dc; v0.2x-claim; overlap:docs/MIGRATION.md, docs/CONVERGENCE.md; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x) | 2026-10-14     |
| `droid-wiki/by-the-numbers.md`                       | By the numbers           | mogelijk-verouderd | overlap:docs/ARCHITECTURE.md metrics; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                   | 2026-10-14     |
| `droid-wiki/deployment.md`                           | Deployment               | mogelijk-verouderd | overlap:docs/RELEASE.md, docs/CANARY.md; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                | 2026-10-14     |
| `droid-wiki/development/debugging.md`                | Debugging                | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/development/index.md`                    | Development              | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/development/patterns-and-conventions.md` | Patterns and conventions | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/development/testing.md`                  | Testing                  | mogelijk-verouderd | vendor-dc; overlap:AGENTS.md commands + tests/; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                         | 2026-10-14     |
| `droid-wiki/development/tooling.md`                  | Tooling                  | mogelijk-verouderd | heavy-lane; overlap:AGENTS.md commands; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                 | 2026-10-14     |
| `droid-wiki/features/execution.md`                   | Execution                | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/features/index.md`                       | Features                 | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/features/security.md`                    | Bounded authority        | mogelijk-verouderd | overlap:docs/SECURITY.md; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                               | 2026-10-14     |
| `droid-wiki/features/snapshots-search.md`            | Snapshots and search     | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/features/target-provisioning.md`         | Target provisioning      | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/features/transport.md`                   | Transport                | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/how-to-monitor.md`                       | Monitoring               | mogelijk-verouderd | overlap:docs/OBSERVABILITY.md; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                          | 2026-10-14     |
| `droid-wiki/lore.md`                                 | Lore                     | mogelijk-verouderd | vendor-dc; v0.2x-claim; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                 | 2026-10-14     |
| `droid-wiki/overview/architecture.md`                | Architecture             | mogelijk-verouderd | overlap:docs/ARCHITECTURE.md, wiki/System-Architecture.md; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)              | 2026-10-14     |
| `droid-wiki/overview/getting-started.md`             | Getting started          | mogelijk-verouderd | vendor-dc; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                              | 2026-10-14     |
| `droid-wiki/overview/glossary.md`                    | Glossary                 | mogelijk-verouderd | overlap:CONCEPTS.md (repo-root); gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                        | 2026-10-14     |
| `droid-wiki/overview/index.md`                       | ChefGroep Commander      | mogelijk-verouderd | vendor-dc; v0.2x-claim; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                 | 2026-10-14     |
| `droid-wiki/packages/audit.md`                       | Audit                    | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/commanderd.md`                  | Daemon                   | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/evidence.md`                    | Evidence                 | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/execution-workspace.md`         | Workspace adapter        | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/execution.md`                   | Execution coordinator    | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/files.md`                       | Files and workspaces     | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/gateway.md`                     | Gateway                  | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/index.md`                       | Packages                 | mogelijk-verouderd | vendor-dc; overlap:docs/ARCHITECTURE.md packages-overzicht; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)             | 2026-10-14     |
| `droid-wiki/packages/ingress-openai-tunnel.md`       | OpenAI tunnel            | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/ingress.md`                     | Ingress registry         | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/jobs.md`                        | Jobs                     | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/mcp-compat.md`                  | MCP compatibility        | mogelijk-verouderd | vendor-dc; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                              | 2026-10-14     |
| `droid-wiki/packages/policy.md`                      | Policy                   | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/protocol.md`                    | Protocol                 | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/screen.md`                      | Screen capture           | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/targets.md`                     | Targets                  | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/packages/tasks.md`                       | Tasks                    | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/reference/configuration.md`              | Configuration            | mogelijk-verouderd | overlap:package.json/.cursor/environment.json bronnen; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                  | 2026-10-14     |
| `droid-wiki/reference/data-models.md`                | Data models              | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/reference/dependencies.md`               | Dependencies             | mogelijk-verouderd | vendor-dc; overlap:package.json/Cargo.toml bronnen; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                     | 2026-10-14     |
| `droid-wiki/reference/index.md`                      | Reference                | mogelijk-verouderd | gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                                                                         | 2026-10-14     |
| `droid-wiki/security.md`                             | Security                 | mogelijk-verouderd | overlap:docs/SECURITY.md, wiki/Security-and-Policy.md; gegenereerde-snapshot 2026-09-24@603dc02 (pre-v0.3.x)                  | 2026-10-14     |

## Opvallende bevindingen

- **ADR-nummering-collision:** `ADR-0009-control-contract-v2.md` en
  `ADR-0009-sandbox-provider-target-fabric.md` delen nummer 0009. Eén van de twee hoort
  vernummerd te worden; beide zijn "Accepted" en inhoudelijk verschillend.
- **droid-wiki/ is één gegenereerde momentopname:** `.wiki-meta.json` toont generatie op
  2026-09-24 vanaf `add-release-workflow@603dc02` — vóór v0.3.x, de OCI-consolidatie en de
  SPACE/Cua- en Auth-landingen van oktober. Geen enkel script of workflow regenereert of
  verifieert deze map; alle 45 pagina's zijn daarmee als geheel `mogelijk-verouderd`.
- **wiki/ bevat twee generaties:** de 2026-09-19 research-set (7 pagina's, expliciet
  momentopname op `main@221e360`, versie 0.2.x) en de nog oudere kernset (6 pagina's op
  v0.2.2) die `wiki/Home.md` zelf "a historical snapshot, not today's fleet status" noemt.
  `Agent-Graph.md` en `Code-Graph.md` zijn daarentegen CI-gegenereerd en actueel.
- **Levende docs met gedateerde statusclaims:** `ROADMAP.md` (v0.2.3-sequentie),
  `VENDOR-REPLACEMENT-AND-ROLLOUT.md` (status 2026-09-17, noemt chef-platform-aws-01),
  `MIGRATION.md`, `CONVERGENCE.md`, `FLEET-VISIBILITY.md`, `ALPHA-DELIVERY.md` refereren
  aan de Jan/AWS-migratiegrens en v0.2.x-gates; de AWS-host is inmiddels van de tailnet af.
- **Retired-lane verwijzingen zijn bewust bewijs:** `docs/ops/2026-09-26-runner-trust-audit.md`,
  `docs/ops/2026-09-30-consolidation-ledger.md` en `docs/audit/2026-10-11-release-consolidation.md`
  documenteren juist de Azure Spot-retirement — die signalen zijn gewenst, geen drift.
- **`docs/audit/` is een bewijsarchief:** 129 bestanden (87 receipts/JSON, 36 md, 6 scripts),
  grotendeels gedateerde canary/rollback/recovery-evidence. Signalen als `aws`/`vendor-dc`
  zijn hier historische context, geen actuele claim.

## Voorgestelde dispositie (VOORSTEL — niets is verwijderd)

Deze lijst is een voorstel van de sweep; **Joep beslist over elke dispositie.**

### Keep

- Alle `current`-bestanden, inclusief het complete `docs/audit/` bewijsarchief,
  `docs/ops/`, `docs/reviews/`, `docs/residual-review-findings/` (gedateerde evidence),
  `docs/adr/` (beide ADR-0009's inhoudelijk), `docs/graph/*` en `wiki/Agent-Graph.md` /
  `wiki/Code-Graph.md` (CI-gegenereerd), schemas en contract-JSON's, `wiki/Home.md`,
  `wiki/_Sidebar.md`, `droid-wiki/.wiki-meta.json`.

### Review

| Bestand/groep                                                                                                                                     | Voorgestelde actie                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/ROADMAP.md`                                                                                                                                 | Actualiseer release-sequentie naar v0.3.x-lijn (2026-10-23 delivery plan is de nieuwere baseline).                                                                |
| `docs/VENDOR-REPLACEMENT-AND-ROLLOUT.md`                                                                                                          | Statusblok 2026-09-17 actualiseren of expliciet als momentopname labelen; AWS-canary-referentie verwerken.                                                        |
| `docs/MIGRATION.md`, `docs/CONVERGENCE.md`                                                                                                        | Jan/AWS-grens actualiseren (AWS off-tailnet); retirement-beslissing bijwerken.                                                                                    |
| `docs/FLEET-VISIBILITY.md`, `docs/ALPHA-DELIVERY.md`                                                                                              | Controleren tegen huidige CHE-200/alpha-status.                                                                                                                   |
| `docs/CURSOR-CLOUD-PROMPT.md`                                                                                                                     | Bootstrap-prompt van voltooide campaign; archiveren onder `docs/ops/` of verwijderen als `.cursor/environment.json` + `CLOUD_AGENT.md` het levende contract zijn. |
| `docs/adr/ADR-0009-*`                                                                                                                             | Één van beide vernummeren (bijv. sandbox-provider → ADR-0024); geen verwijdering.                                                                                 |
| `docs/plans/2026-08-28-*, -2026-09-05-, -2026-09-13-`                                                                                             | Voltooide plannen: als evidence houden of naar `docs/ops/`/`docs/audit/` verplaatsen.                                                                             |
| `docs/plans/2026-09-17-che-199-vendor-off-execution.md`                                                                                           | Plan herzien: doelhost AWS bestaat niet meer; CHE-199 staat nog open.                                                                                             |
| `docs/releases/v0.2.0-rc.md`                                                                                                                      | RC-document van al uitgebrachte en opgevolgde versie; houden als release-notities of verwijderen.                                                                 |
| `wiki/2026-09-19-*` (7)                                                                                                                           | Research-momentopnamen v0.2.x: behouden als gedateerd onderzoek of verplaatsen naar een `wiki/archive/`-structuur.                                                |
| `wiki/` oude kernset (System-Architecture, Design-Rationale, Execution-Lifecycle, Improvement-Plan, Operations-and-Evidence, Security-and-Policy) | Home.md noemt ze al "historical snapshot": verwijderen, archiveren of consolideren in `docs/`.                                                                    |
| `droid-wiki/` (45 md)                                                                                                                             | Regenereren vanaf huidige main, of de hele map retireren nu `docs/` + `wiki/` + `docs/graph/` dezelfde rol dekken; tot dan als verouderd labelen.                 |

### Verwijder-kandidaat

| Bestand                                 | Reden                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------- |
| `wiki/Code-Graph-2026-09-09-Archive.md` | Gearchiveerde gegenereerde graaf; `wiki/Code-Graph.md` is de CI-ververste opvolger. |

Geen andere verwijdering wordt nu voorgesteld: gedateerde evidence is repo-conventie
("keep evidence in the repository"), en de overlap-kandidaten verdienen eerst een
consolidatie-besluit van Joep.
