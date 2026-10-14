# Packages

The repository has 15 first-party Node package manifests and 2 Rust crates. They are documented by responsibility below; the root package orchestrates scripts rather than declaring an npm workspaces array.

| Area | Implementation and reading |
| --- | --- |
| Contracts | [Protocol](protocol.md): addresses, results and identity metadata. |
| Transport | [Gateway](gateway.md): HTTP/MCP request lifecycle and optional workspace app. |
| Native runtime | [Daemon](commanderd.md): process supervision, search and native snapshots. |
| Execution | [Jobs](jobs.md), [tasks](tasks.md), [coordinator](execution.md). |
| Mutations | [Files and workspaces](files.md), [workspace adapter](execution-workspace.md). |
| Authority and records | [Policy](policy.md), [audit](audit.md), [evidence](evidence.md). |
| New compute | [Targets](targets.md): provider lifecycle and placement library. |
| Optional ingress | [Registry](ingress.md), [OpenAI tunnel](ingress-openai-tunnel.md). |
| Desktop authority | [Screen capture](screen.md). |
| Compatibility | [MCP compatibility and stdio](mcp-compat.md). |

## Coverage map

All directories immediately under `packages/` and `crates/` are covered above. The Rust protocol crate shares the protocol page. Gateway UI code at `packages/gateway/ui/workspace.html` shares the gateway/transport discussion. Compatibility utilities and tool wrappers are covered by their parent package rather than separate pages.

`scripts/` and `deploy/linux/` are covered in [tooling](../development/tooling.md) and [deployment](../deployment.md). `tests/` is covered in [testing](../development/testing.md). `vendor/upstream-desktop-commander/`, `third_party/` and `LICENSES/` are provenance inputs, not additional production packages. Repository agent overlays are documented in tooling. Generated/local `runtime/` content and unrelated `wiki/` pages were not used as product subsystems or copied into this wiki.

The manifests in `package.json`, `packages/*/package.json` and `Cargo.toml` are the package/version sources. Domain bylines use default-branch Git aliases, not feature-branch author frequency or official ownership assignments.
