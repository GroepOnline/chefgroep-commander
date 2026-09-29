# Generated agent, tool and CI graph

> Generated from source; do not edit manually. SHA-256 input fingerprint: `a11adabb15ab677aa65158cfc0547897a61a0285a41e2ee5c6f0b9efd07b020b`. Source files: 161. Direct-import test files: 158.

## Client and agent entrypoints

```mermaid
flowchart LR
  agent_ChatGPT["ChatGPT"]
  agent_ChefApp["ChefApp"]
  agent_Claude["Claude"]
  agent_Codex["Codex"]
  agent_Cursor["Cursor"]
  agent_Kater["Kater"]
  agent_Pi["Pi"]
  config_agents["Repository agent instructions"]
  config_overlay["Compound Engineering overlay"]
  module_packages_gateway["packages/gateway"]
  skill_chefgroep_arena["chefgroep-arena"]
  skill_chefgroep_commander_compound_engineering["chefgroep-commander-compound-engineering"]
  skill_verify_chefgroep_commander["verify-chefgroep-commander"]
  surface_cursor_config["Cursor MCP registration"]
  surface_cursor_env["Cursor cloud environment"]
  surface_mcp["MCP HTTP / stdio surface"]
  agent_ChatGPT --> surface_mcp
  agent_ChefApp --> surface_mcp
  agent_Claude --> surface_mcp
  agent_Codex --> surface_mcp
  agent_Cursor --> skill_chefgroep_arena
  agent_Cursor --> skill_chefgroep_commander_compound_engineering
  agent_Cursor --> skill_verify_chefgroep_commander
  agent_Cursor --> surface_cursor_config
  agent_Cursor --> surface_cursor_env
  agent_Kater --> surface_mcp
  agent_Pi --> surface_mcp
  config_agents --> agent_Claude
  config_agents --> agent_Codex
  config_agents --> agent_Cursor
  config_agents --> agent_Kater
  config_agents --> agent_Pi
  config_agents --> config_overlay
  skill_verify_chefgroep_commander --> module_packages_gateway
  surface_cursor_config --> surface_mcp
  surface_cursor_env --> module_packages_gateway
  surface_mcp --> module_packages_gateway
```

All seven harness entries originate from the README. Cursor also has a tracked MCP registration and cloud environment. Other client edges mean **documented clients, not verified connected sessions**. Skills are tracked definitions, not evidence they ran. The overlay explicitly has `work_engine_mode: off`.

## Source-derived inventory

- agent: 7
- config: 2
- generator: 1
- job: 13
- module: 17
- rust: 2
- skill: 3
- surface: 3
- test: 158
- tool: 7
- workflow: 2

Graph edges: 239. Direct test imports are **not** test pass or coverage claims. Gateway tool nodes represent declared names, not observed live MCP discovery.

## Interactive exploration

Open [self-contained graph explorer](../docs/graph/agent-graph.html) locally: searchable nodes, client/module/tool/CI/test filters, neighbourhood focus, click-to-inspect evidence and source links, keyboard navigation, and selectable relationship types. [Download graph JSON](../docs/graph/agent-graph.json) and [Graphviz DOT](../docs/graph/agent-graph.dot) for agent tooling. [Module graph](Code-Graph) is generated from the same input.

## Evidence limitations and refresh contract

- No private host telemetry or secrets are consumed. No live fleet or active-agent status is implied.
- Build step regenerates the graph; CI `--check` detects drift without modifying PR files.
- Daily / on-main CI regeneration opens a review PR when the generated graph is stale; protected main is never written directly. A bot-created PR may need an authorized human or app-triggered CI run under GitHub token restrictions.
- A failed or queued runner does not count as a passed freshness check.
