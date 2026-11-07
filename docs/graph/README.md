# Commander source graph: agent guide and operational contract

The five generated outputs live here (`agent-graph.json`, `.dot`, `.html`) and in `wiki/Agent-Graph.md` and `wiki/Code-Graph.md`. They are generated from first-party tracked source. The old manual code graph is preserved as `wiki/Code-Graph-2026-09-09-Archive.md` and is explicitly historical.

This source graph is not the execution graph. `packages/graph` is the serverless control spine (ADR-0024). Projecting this document keeps `authority: false` and `executable: false`. ADR-0025 (Proposed) allowlists four node ids as serverless control steps (`module:packages/graph`, `module:packages/policy`, `module:packages/protocol`, `module:packages/audit`). Only those ids may be visited. Any other node used as a route or an operation is rejected. Do not route a device from a node in this file.

## Read and reproduce

- Open `docs/graph/agent-graph.html` as a local HTML file (self-contained, no network requests) or serve it from an authenticated internal static host. GitHub's source viewer shows/downloads HTML rather than running an interactive app. Never publish this private-repo inventory on unauthenticated Pages.
- Use the layer chooser to switch client/agent routes, modules, MCP tools, CI jobs, tests or all relations. Search a node, follow 1-3 neighbours, filter relation types, inspect the exact tracked source location, and use the keyboard or node list on smaller screens.
- Run `node scripts/generate-agent-graph.mjs` after changing tracked source, client or agent configuration, test imports, tools or CI. Run `node scripts/generate-agent-graph.mjs --check` to prove all five outputs match source. No package install, browser, LLM or provider credentials are needed.
- Read JSON `schema`, `input_sha256`, nodes' `status`/`source`, and edge `evidence` before drawing conclusions. DOT is an interchange format; Mermaid pages are a compact reading view.

## What is and is not captured

The scanner extracts JS/TS ESM/CJS static import declarations and literal dynamic imports as approximate source dependencies; Cargo `path` dependencies; declared `machine.*` tool names in gateway source; README-listed clients; tracked Cursor MCP/environment and skill definitions; Devin Desktop client docs and the opt-in `.devin/mcp_config.example.json`; root agent/overlay instructions; workflow jobs and direct test-to-module imports. Devin's example config edges are labeled `documented-only`: the example is not active project or user configuration and does not prove a client connection. It excludes `vendor/`, generated outputs, build products, private host state and secrets. Unresolved imports, dataflow, dynamic target routing, runtime tool registration conditions, transitive test coverage, live client enrollment and remote process availability require separate evidence. An unlinked test does not imply the test is ineffective.

The portable plugin's curated skill catalog is read from
`scripts/package-chatgpt-plugin.mjs`. Its declared skill files and generator
participate in the input fingerprint, including a newly declared skill before
staging. `packages-skill` edges mean package contents, never a ChatGPT/Codex
installation, successful OAuth consent or active skill invocation.

Evidence flags: `source-verified` = code/config exists; `documented-only` = a stated client/relationship not proven connected; `configured-only` = configuration/skill is present, not a successful invocation. Edge kinds describe declared relationships, **never current operational health**. Never infer agent model routing, active device sessions or vendor-off success from this graph.

## Refresh and permissions

Where Husky has been installed, the repository pre-commit hook formats staged sources and then stages only the five generated outputs. The existing CI `quality` job uses `--check` and fails if source and outputs drift. `graph-refresh.yml` runs after relevant `main` changes, daily at 03:23 UTC and on manual dispatch, generating a **draft PR only if necessary**. It does not bypass branch protection, merge, stop services or touch any deployment. Its write token is restricted to the trusted refresh job and checkout does not retain credentials; push uses the job-local `gh` credential helper. The runner needs Node 22.23.2, `gh`, network access to GitHub, and appropriate Actions permissions. Repositories that disable GitHub Actions PR creation or whose runner is offline will not auto-publish; check the workflow run before claiming a refresh happened. GitHub's `GITHUB_TOKEN` may not trigger ordinary PR CI on a bot-created PR; an authorized external trigger/review is still required.

The 19 September source/provenance and fleet research chapters are **frozen historical audits**, not regenerated live dashboards. CI refreshes source-derived graph outputs only, to avoid silently rewriting facts that need runtime or legal verification.
