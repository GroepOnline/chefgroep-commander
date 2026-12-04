# Commander documentation map

> Source and navigational index as of 2026-10-18. Paths below are repository documentation, not installed or deployed feature proofs.

## For operators

| Need                                                   | Document                                        |
| ------------------------------------------------------ | ----------------------------------------------- |
| Resolve host/source/worktree identity                  | [Workspace](WORKSPACE.md)                       |
| Run tests and prove source / runtime / user acceptance | [Commander Operations](COMMANDER-OPERATIONS.md) |
| Understand human alpha acceptance                      | [Operator Alpha](ALPHA-DELIVERY.md)             |
| Connect the real first-party ChatGPT App               | [ChatGPT App](CHATGPT-APP.md)                   |
| Inspect fleet releases and real run evidence           | [Fleet Visibility](FLEET-VISIBILITY.md)         |
| Choose a dev, local smoke, release or pilot container | [Containers](CONTAINERS.md) |
| Evaluate a managed gateway pilot | [Cloud Run reference](GCLOUD-CLOUD-RUN.md) |
| Cut an exact artifact                                  | [Release](RELEASE.md)                           |
| Prove vendor-off canary and rollback                   | [Canary](CANARY.md)                             |
| Migrate installed fleet                                | [Migration](MIGRATION.md)                       |

## For engineering

| Need                                                     | Document                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| First-party gateway, daemon, protocol and provider seams | [Architecture](ARCHITECTURE.md)                            |
| Serverless control graph and combo host                  | [ADR-0025](adr/ADR-0025-serverless-graph-control-plane.md) |
| Allowlisted source-graph control steps                   | [ADR-0026](adr/ADR-0026-source-graph-control-allowlist.md) |
| Hash-chained serverless graph walk                       | [ADR-0027](adr/ADR-0027-graph-walk-hash-chain.md)          |
| Native daemon ownership and restart quarantine           | [ADR-0028](adr/ADR-0028-native-daemon-no-bus-graph.md)     |
| Identity, capabilities, egress and audit trust           | [Security](SECURITY.md)                                    |
| Existing-device vs sandbox semantics                     | [Operating Model](OPERATING-MODEL.md)                      |
| Versioned wire contract                                  | [Protocol v1](protocol/v1.md)                              |
| Accepted design decisions                                | [ADRs](adr/)                                               |
| Historical M0–M5 engineering sequence                    | [Roadmap](ROADMAP.md)                                      |
| Third-party license inventory                            | [Third Party](../THIRD_PARTY.md)                           |

## For product builders

| Need                                                    | Document                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Complete product purpose, personas, business hypotheses | [Product Vision](PRODUCT-VISION.md)                                                  |
| Control Center/mobile/GUI and ChatGPT user journeys     | [Product Experience](PRODUCT-EXPERIENCE.md)                                          |
| Delivery sequencing and verifiable acceptance           | [Product Delivery](PRODUCT-DELIVERY.md)                                              |
| Isolated, truly interactive public demo                 | [Public Product Demo](PUBLIC-PRODUCT-DEMO-GRANT.md)                                  |
| Implementation tracking                                 | [Commander epic #217](https://github.com/GroepOnline/chefgroep-commander/issues/217) |

## Ownership and trust reminder

- **Runtime:** commanderd per device, gateway with per-process legacy MCP sessions, typed protocol and capability policy.
- **Presentation:** existing operator-web, optional first-party ChatGPT MCP App and CLI; no second execution engine.
- **Providers:** fresh disposable targets through optional target fabric; not existing enrolled fleet devices.
- **Integrations:** ChefFactory, Status, Auth, Brain, ChefShare, Herdr and Kater remain optional external owners/adapters.
- **Release truth:** source -> check/review -> artifact -> installed -> running -> actual user action. Never skip a proof layer.

The ChatGPT operator skills submission is tracked in [chefgroep-skills #134](https://github.com/GroepOnline/chefgroep-skills/pull/134); their presence in Git is not installation into a user's ChatGPT library.
