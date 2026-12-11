# Agent readiness: chefgroep-commander

- Git reference: [`main` at `30ff07cab751`](https://github.com/GroepOnline/chefgroep-commander/tree/30ff07cab751bd1674301158f7c0b4e4ad8045ef)
- Evaluated: 2026-11-29 UTC
- Model: `gpt-6.2-sol` (`medium`)
- Method: static baseline against the 84 Factory criterion keys. No app, production or CI jobs were run for this assessment.
- Scores: `passing/applicable`; partial means some applications pass. Skipped criteria distinguish not applicable from not verified. Factory computes its own level.

## Summary

Commander ships a Node HTTP/MCP gateway, a Rust device daemon, a stdio client, and three optional ingress or contract surfaces. Its chief readiness gap is uneven local verification: the core has substantial checks, but browser QA requires a separately provisioned browser and the Sites build is outside the canonical gate.

**Signals:** 52 pass, 4 partial, 17 gap, 9 not verified, 2 not applicable.

## Application scope

- `packages/gateway`: Node HTTP/MCP control plane with the embedded Operator Web and ChatGPT widgets.
- `crates/commanderd`: Independently built Rust binary for device-local process supervision, search, and snapshots.
- `packages/mcp-compat`: Runnable stdio MCP client that forwards requests to the gateway rather than executing locally.
- `packages/ingress-openai-tunnel`: Separately runnable supervisor for the optional OpenAI tunnel client.
- `packages/mcp-cloudflare`: Separately runnable local Worker for contract discovery. Public deployment and local execution are disabled.
- `integrations/chatgpt-sites-commander`: Separately built Sites application that bridges authenticated MCP requests to the gateway.

## Improvement plan

| # | Priority | Change | Owner role | Prerequisites | Acceptance check |
| --- | --- | --- | --- | --- | --- |
| 1 | P1 | 1. Add a non-mutating prerequisite preflight to scripts/local-verify.mjs and align README.md and AGENTS.md with the actual hooks. Report missing prerequisites by check profile. | Developer experience maintainer | None | Fixture tests cover a ready profile and each missing prerequisite. A fresh supported checkout runs the focused gateway suite; a missing prerequisite exits nonzero without changing tracked files. |
| 2 | P1 | 2. Add a locked Sites acceptance target in integrations/chatgpt-sites-commander/package.json for semantic TypeScript checking, a production build, and a built-route test with a local fake upstream. | Sites integration maintainer | Item 1 | A fresh install builds and passes an authorized request and a denied request through the built route without external credentials or publishing. |
| 3 | P1 | 3. Make the existing Operator Web browser suite an explicit local QA profile using a provisioned, pinned browser. Fail rather than silently skip when that profile is requested. | Frontend QA maintainer | Item 1 and an approved browser provisioning path | On a clean approved environment, the suite records zero skips and covers sign-in, refresh failure, and sign-out. Without the browser, the requested profile fails with a clear prerequisite message. |
| 4 | P2 | 4. Add the locally verified Sites and browser profiles to scoped CI and record exact-commit results before changing any required gates. | CI maintainer | Items 2 and 3 | Ten representative runs report both profile outcomes, queue and execution durations, and zero silent skips before any gate becomes required. |
| 5 | P2 | 5. Extend the existing canary and rollback verification around deploy/linux/rollback.sh to rehearse restoration with two immutable artifacts in a disposable environment. | Release engineering maintainer | Two reviewed artifacts and an approved disposable native test environment | A receipt verifies the expected source and digest before and after rollback, a successful post-rollback smoke check, and exclusion of ineligible artifacts before any rollout decision. |

**Suggested first implementation PR:** Implement only the core prerequisite preflight in scripts/local-verify.mjs, extend tests/ci/local-verify.test.mjs, and align README.md and AGENTS.md with the hooks. Regenerate the declared graph outputs if affected. Exclude browser provisioning, Sites build changes, CI gate changes, and deployment work.

## Verification boundaries

- Reviewed the supplied snapshot attributed to main commit 30ff07cab751bd1674301158f7c0b4e4ad8045ef. The snapshot has no usable Git metadata, so the SHA and tracked-file membership could not be independently verified.
- Inspected project guidance, first-party manifests, QA and CI definitions, operating documentation, and selected entrypoints and test structure. Counted runnable or buildable entrypoints, not embedded UI modules, library exports, or alternate packaging.
- Ran no commands, installs, builds, tests, scans, browser sessions, or deployments. No CI results, live settings, or runtime state were verified; no files were changed.

## Style and validation

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `lint_config` | 1/1 | Syntax, workflow, and Rust lint are configured in .github/workflows/ci.yml; Sites also declares Oxlint in its manifest. |
| `type_check` | 1/1 | The Rust lint lane compiles typed targets in .github/workflows/ci.yml; scripts/ci/check-sources.mjs checks JS contracts, not semantic types. |
| `formatter` | 1/1 | .prettierrc and .lintstagedrc configure staged formatting; .github/workflows/ci.yml checks Rust formatting. |
| `pre_commit_hooks` | 1/1 | .husky/pre-commit formats staged files, checks staging consistency, regenerates the graph, and checks source contracts. |
| `strict_typing` | 2/6 | crates/commanderd/Cargo.toml defines a typed Rust binary; integrations/chatgpt-sites-commander/tsconfig.json enables strict mode. The other entrypoints use JavaScript. |
| `naming_consistency` | 1/1 | scripts/ci/check-sources.mjs enforces source and manifest conventions; package.json and test paths consistently use suite names. |
| `cyclomatic_complexity` | 0/1 | No explicit cyclomatic complexity rule or threshold in inspected lint commands and CI definitions. |
| `large_file_detection` | 0/1 | No per-file size gate in inspected CI or source checks; PR admission caps aggregate diff size. |
| `dead_code_detection` | 1/1 | .github/workflows/ci.yml runs Rust Clippy with warnings denied, including compiler dead-code warnings; JavaScript parity is not established. |
| `duplicate_code_detection` | 0/1 | No duplicate-code rule or scanner invocation in inspected lint and workflow definitions. |
| `code_modularization` | 1/1 | docs/ARCHITECTURE.md separates transport, policy, and device execution; scripts/check-standalone-boundary.mjs checks dependency boundaries. |
| `tech_debt_tracking` | 1/1 | docs/ROADMAP.md records deferred work; .github/workflows/ci-failure-ledger.yml reconciles issues for recurring CI failure classes. |
| `n_plus_one_detection` | 0/1 | No database query-count check or N+1 detector in inspected audit tests and CI definitions. |

## Build system

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `build_cmd_doc` | 6/6 | README.md documents core build and run paths; packages/mcp-compat/README.md, packages/ingress-openai-tunnel/README.md, packages/mcp-cloudflare/README.md, and integrations/chatgpt-sites-commander/README.md cover the others. |
| `deps_pinned` | 1/1 | package-lock.json, Cargo.lock, packages/mcp-cloudflare/package-lock.json, and integrations/chatgpt-sites-commander/package-lock.json record resolved dependency versions. |
| `vcs_cli_tools` | 1/1 | docs/agents/issue-tracker.md documents GitHub CLI conventions; .github/workflows/ci-failure-ledger.yml installs a pinned GitHub CLI. |
| `automated_pr_review` | 1/1 | .github/scripts/pr-policy.mjs automates PR admission and size review; it does not provide substantive code review. |
| `agentic_development` | 1/1 | AGENTS.md defines agent workflows, and wiki/Agent-Graph.md maps declared clients, tools, tests, and CI. |
| `fast_ci_feedback` | Not verified | Not verified: Cheap admission is configured, but exact-head queue time and time to feedback were not observed. |
| `build_performance_tracking` | 0/1 | No build-duration baseline or trend gate in inspected build workflows; benchmarks/README.md covers runtime, not build time. |
| `deployment_frequency` | Not verified | Not verified: Publication workflows and release history do not establish deployment frequency. |
| `single_command_setup` | 1/1 | scripts/cloud-agent-install.sh provides one bootstrap for the supported core cloud-agent profile, not every optional app. |
| `feature_flag_infrastructure` | Not applicable | N/A: The inspected product uses runtime configuration and capability policy, not a product feature-flag system. |
| `release_notes_automation` | 1/1 | .github/workflows/release-artifact.yml invokes scripts/write-release-notes.mjs to produce notes from the artifact manifest. |
| `progressive_rollout` | 1/1 | docs/CANARY.md and docs/ROADMAP.md define exact-artifact canary gates and staged retirement; no rollout was verified. |
| `rollback_automation` | 1/1 | deploy/linux/rollback.sh implements reviewed-artifact rollback, with service-scope limitations documented in docs/CANARY.md. |
| `monorepo_tooling` | 1/1 | Cargo.toml defines the native workspace; package.json orchestrates cross-package suites and convergence checks. |
| `heavy_dependency_detection` | 0/1 | No dependency weight or growth budget in inspected manifests, release checks, and CI definitions. |
| `unused_dependencies_detection` | 0/1 | No unused-dependency analyzer in inspected npm scripts or CI; Rust warnings do not cover this. |
| `version_drift_detection` | 1/1 | scripts/check-version-sync.mjs checks coordinated versions, and .github/workflows/ci.yml runs the check before expensive jobs. |
| `release_automation` | 1/1 | .github/workflows/release-artifact.yml defines native artifact builds and publication; .github/workflows/release.yml checks readiness separately. |
| `dead_feature_flag_detection` | Not applicable | N/A: No managed product flag lifecycle was identified in the inspected manifests or architecture. |

## Testing

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `unit_tests_exist` | 6/6 | Component tests span tests/gateway/, crates/commanderd/src/, tests/deploy/stdio-launcher.test.mjs, tests/ingress/, and tests/gateway/chatgpt-sites-bridge.test.mjs. |
| `integration_tests_exist` | 5/6 | Gateway, native, stdio, tunnel, and Worker integration fixtures exist under tests/ and crates/commanderd/tests/; Sites tests bypass the built app. |
| `unit_tests_runnable` | Not verified | Not verified: Node and Cargo test entrypoints are declared, but no clean-environment execution was authorized. |
| `test_performance_tracking` | 1/1 | .github/workflows/ci.yml collects per-file Node timing artifacts and reports budget overruns without gating merges. |
| `flaky_test_detection` | 1/1 | .github/workflows/ci.yml repeats the restart persistence regression five times; this is targeted race detection, not suite-wide tracking. |
| `test_coverage_thresholds` | 0/1 | No coverage percentage gate in inspected npm scripts, Cargo configuration, or CI definitions. |
| `test_naming_conventions` | 1/1 | package.json selects suite-scoped .test.mjs files, and scripts/local-verify.mjs validates focused test paths. |
| `test_isolation` | 1/1 | scripts/local-verify.mjs sets the isolation flag; tests/deploy/stdio-launcher.test.mjs uses local fixtures, not an installed gateway. |
| `interactive_qa_exists` | 1/2 | tests/browser/operator-web.test.mjs covers gateway UI interactions; no executable browser journey was found for the separately built Sites UI. |
| `interactive_qa_runnable` | Not verified | Not verified: The gateway browser suite requires explicit browser provisioning, and no browser session was run. |

## Documentation

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `agents_md` | 1/1 | AGENTS.md documents build and test lanes, architecture boundaries, and exact-head evidence requirements. |
| `readme` | 1/1 | README.md explains what Commander ships and separates source validation, artifact publication, and runtime acceptance. |
| `automated_doc_generation` | 1/1 | scripts/generate-agent-graph.mjs produces source-derived Markdown and an interactive graph, with drift checked in CI. |
| `skills` | 1/1 | .cursor/skills/verify-chefgroep-commander/SKILL.md defines project QA, and packages/plugin/skills/commander-jobs/SKILL.md documents an operator workflow. |
| `documentation_freshness` | 0/1 | README.md places full tests in pre-commit, but .husky/pre-commit explicitly delegates them to pre-push and CI. |
| `api_schema_docs` | 1/1 | docs/protocol/v1.md explains addressing and envelopes and references the machine-readable packages/protocol/schema/v1.json. |
| `service_flow_documented` | 1/1 | docs/ARCHITECTURE.md maps client ingress through gateway policy and transport to explicit device handoff. |
| `agents_md_validation` | 0/1 | No dedicated AGENTS.md content or command validator in inspected CI; graph freshness only checks derived output. |

## Development environment

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `devcontainer` | 1/1 | .devcontainer/devcontainer.json declares Node and Rust features, locked npm installation, and hook setup. |
| `env_template` | 1/1 | integrations/chatgpt-sites-commander/.env.example provides a checked-in template for the Sites bridge configuration. |
| `local_services_setup` | 1/1 | README.md and docs/CLOUD_AGENT.md document local gateway startup, runtime prerequisites, and native health verification. |
| `database_schema` | 1/1 | packages/audit/src/schema.sql defines the embedded SQLite audit schema; packages/audit/src/store.js checks schema compatibility. |
| `devcontainer_runnable` | Not verified | Not verified: The devcontainer definition was inspected, but container creation and post-create checks were not run. |

## Debugging and observability

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `structured_logging` | 1/1 | packages/audit/src/store.js stores structured audit events, and the tunnel CLI emits JSON lifecycle records. |
| `distributed_tracing` | 0/1 | No span exporter in inspected gateway diagnostics; protocol trace identifiers support correlation, not end-to-end span collection. |
| `metrics_collection` | 0/1 | No operational metrics collector in inspected gateway diagnostics or CI; health snapshots and test telemetry serve different purposes. |
| `code_quality_metrics` | 1/1 | .codefactor.yml declares analysis scope and exclusions; metric publication, recency, and enforcement were not verified. |
| `error_tracking_contextualized` | 1/1 | packages/gateway/src/observability.mjs configures opt-in error tracking with allowlisted service, release, and error classification fields. |
| `alerting_configured` | Not verified | Not verified: Opt-in diagnostics do not establish alert rules, delivery destinations, or on-call routing. |
| `runbooks_documented` | 1/1 | docs/COMMANDER-OPERATIONS.md explains evidence and recovery; docs/CANARY.md details rollback gates and scope limitations. |
| `deployment_observability` | 1/1 | deploy/linux/doctor-health.mjs and packages/gateway/src/release-identity.mjs support release-aware health diagnostics; live collection was not verified. |
| `health_checks` | 4/5 | Gateway, Worker, and tunnel expose health; packages/jobs/src/runtime-health.js probes the daemon. Sites lacks a dedicated check; stdio is excluded. |
| `circuit_breakers` | 0/1 | No circuit breaker in inspected gateway routing and tunnel supervision; retry backoff does not isolate repeated downstream failures. |
| `profiling_instrumentation` | 0/1 | No profiler or profiling workflow in inspected gateway diagnostics or native benchmark tooling; benchmarks measure outcomes. |

## Security

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `branch_protection` | Not verified | Not verified: A declared merge gate does not establish GitHub rulesets or required status checks. |
| `secret_scanning` | 1/1 | .github/workflows/ci.yml configures a pinned Gitleaks working-tree scan with redacted output and a failing exit code. |
| `codeowners` | 0/1 | No CODEOWNERS file in the inspected repository root, .github/, or docs/. |
| `automated_security_review` | 1/1 | .github/workflows/codeql.yml configures static analysis; .github/workflows/ci.yml adds dependency and workflow security audits. |
| `dependency_update_automation` | 1/1 | .github/dependabot.yml schedules grouped updates for Actions, Cargo, and all three npm dependency trees. |
| `gitignore_comprehensive` | 1/1 | .gitignore excludes dependency, build, runtime, local configuration, and environment files while preserving the example template. |
| `dast_scanning` | 0/1 | No dedicated DAST scanner in inspected HTTP and security workflows; functional negative tests are not DAST. |
| `pii_handling` | 1/1 | docs/OBSERVABILITY.md defines excluded data; packages/gateway/src/observability.mjs rebuilds outbound events from allowlisted fields. |
| `privacy_compliance` | Not verified | Not verified: Repository privacy controls do not establish legal compliance, retention enforcement, or reviewed operational procedures. |
| `secrets_management` | 1/1 | docs/SECURITY.md defines secret handling; packages/ingress-openai-tunnel/README.md documents scoped, file-backed credentials. |
| `log_scrubbing` | 1/1 | packages/audit/src/redact.js and packages/ingress-openai-tunnel/src/redact.mjs provide redaction at audit and adapter boundaries. |
| `min_release_age` | 1/1 | .github/dependabot.yml configures a seven-day update cooldown; it does not enforce minimum age for manual upgrades. |

## Task discovery and product

| Criterion | Score | Evidence or reason |
| --- | --- | --- |
| `issue_templates` | 1/1 | .github/ISSUE_TEMPLATE/bug.yml and .github/ISSUE_TEMPLATE/feature.yml provide structured intake for defects and feature requests. |
| `issue_labeling_system` | 1/1 | .github/labels.json and .github/workflows/labels.yml define the label catalog and synchronization; docs/agents/issue-tracker.md explains usage. |
| `backlog_health` | Not verified | Not verified: Repository plans and tracker conventions do not establish current triage, ownership, or backlog age. |
| `pr_templates` | 1/1 | .github/pull_request_template.md provides a standard PR body for change and verification evidence. |
| `product_analytics_instrumentation` | 1/1 | packages/gateway/src/observability.mjs implements opt-in PostHog CLI events with restricted fields; production enablement is unverified. |
| `error_to_insight_pipeline` | 0/1 | No automated diagnostic-to-triage workflow in inspected configurations; docs/OBSERVABILITY.md explicitly defers Sentry and PostHog automation. |
