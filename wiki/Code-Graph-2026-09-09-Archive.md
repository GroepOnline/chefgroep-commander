# Code graph

> **Snapshot method — 2026-09-09, `main@66c78118831818a0876f3bec61f546c90839d047`.** Edges below were derived from workspace manifests and direct cross-package source imports found in the repository. They describe compile/import coupling, not every runtime call. Dynamic loading, test-only edges and deployment wiring may be absent.

## Package dependency graph

```mermaid
flowchart LR
  protocol[packages/protocol]
  audit[packages/audit]
  policy[packages/policy]
  jobs[packages/jobs]
  files[packages/files]
  tasks[packages/tasks]
  gateway[packages/gateway]
  mcp[packages/mcp-compat]
  ingress[packages/ingress]
  oai[packages/ingress-openai-tunnel]
  screen[packages/screen]
  targets[packages/targets]
  execution[packages/execution]
  workspace[packages/execution-workspace]
  daemon[crates/commanderd]
  rprotocol[crates/protocol]
  daytona[@daytona/sdk]

  audit --> protocol
  jobs --> protocol
  jobs --> policy
  jobs --> audit
  files --> protocol
  files --> policy
  tasks --> protocol
  tasks --> jobs
  gateway --> protocol
  gateway --> jobs
  gateway --> policy
  gateway --> audit
  gateway --> tasks
  gateway --> files
  gateway --> screen
  gateway --> targets
  mcp --> protocol
  mcp --> audit
  mcp --> jobs
  mcp --> files
  mcp --> policy
  oai --> ingress
  oai --> jobs
  oai --> policy
  workspace --> files
  workspace --> execution
  targets --> daytona
  daemon --> rprotocol
```

## Layered interpretation

```mermaid
flowchart TB
  subgraph Facades_and_ingress
    mcp2[mcp-compat]
    oai2[ingress-openai-tunnel]
    ingress2[ingress]
  end
  subgraph Control_plane
    gateway2[gateway]
    targets2[targets]
  end
  subgraph Execution_services
    tasks2[tasks]
    jobs2[jobs]
    files2[files]
    screen2[screen]
    execution2[execution]
    workspace2[execution-workspace]
  end
  subgraph Foundations
    policy2[policy]
    audit2[audit]
    protocol2[protocol]
  end
  subgraph Native_runtime
    daemon2[commanderd]
    rprotocol2[Rust protocol]
  end

  Facades_and_ingress --> Control_plane
  Control_plane --> Execution_services
  Execution_services --> Foundations
  Control_plane --> Native_runtime
  daemon2 --> rprotocol2
```

## High-coupling observations

- `gateway` is the principal composition root and therefore has the widest dependency surface.
- `protocol` is the shared leaf contract for JS packages and should remain low-dependency.
- `jobs` combines protocol, policy and audit concerns; changes here have broad execution impact.
- `mcp-compat` deliberately spans old compatibility and new first-party packages, making it a migration seam rather than a clean foundation.
- `ingress-openai-tunnel` correctly depends on generic ingress, but also reuses jobs environment handling and policy secret checks.
- `execution-workspace` is a bridge between generic execution state and transactional file behavior.
- Rust `commanderd` depends on the Rust protocol crate; cross-language conformance must be tested because the JS and Rust graphs are separate at compile time.

## Boundary risks

1. Cross-package imports frequently reference another package's `src/` paths, so internal refactors can break consumers.
2. The graph is documented manually and can drift.
3. Dynamic/runtime provider and adapter wiring is not visible from static imports alone.
4. Package ownership is conceptual because the root Node manifest does not declare package workspaces.
5. JS and Rust protocol implementations can diverge without shared generated vectors.

## Recommended generated outputs

A future `scripts/codegraph.mjs` should emit:

- `artifacts/codegraph.json` — nodes, typed edges and source locations;
- `artifacts/codegraph.dot` — tooling/interchange;
- `wiki/Code-Graph.md` — deterministic human view;
- forbidden-edge findings, cycles and deep-import violations;
- a SHA/method header so the graph cannot be mistaken for live truth.

Generation should parse ESM/TS imports, package entry points, `Cargo.toml` path dependencies and selected runtime registries. CI should regenerate and fail on a diff.
