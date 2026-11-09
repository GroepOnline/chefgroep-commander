# Packages

The repository has **19 first-party Node package manifests** (all version
`0.3.9`), the `packages/plugin` portable-skills container (no manifest), and
**2 Rust crates**. They are documented by responsibility below; the root package
orchestrates scripts rather than declaring an npm workspaces array.

| Area | Implementation and reading |
| --- | --- |
| Contracts | [Protocol](Packages-protocol.md): addresses, results and identity metadata. |
| Control plane | [Graph](Packages-graph.md): serverless request spine and handoff verification. |
| Transport | [Gateway](Packages-gateway.md): HTTP/MCP request lifecycle, fleet bind and optional workspace app. |
| Presentation | [Operator web](Packages-operator-web.md): read-only operator surface and WebMCP snapshot tool. |
| Native runtime | [Daemon](Packages-commanderd.md): process supervision, search and native snapshots. |
| Execution | [Jobs](Packages-jobs.md), [tasks](Packages-tasks.md), [coordinator](Packages-execution.md). |
| Mutations | [Files and workspaces](Packages-files.md), [workspace adapter](Packages-execution-workspace.md). |
| Authority and records | [Policy](Packages-policy.md), [audit](Packages-audit.md), [evidence](Packages-evidence.md). |
| New compute | [Targets](Packages-targets.md): provider lifecycle, placement and SPACE admission. |
| Computer use | [Computer](Packages-computer.md): opt-in CUA driver and spaces transport client. |
| Optional ingress | [Registry](Packages-ingress.md), [OpenAI tunnel](Packages-ingress-openai-tunnel.md), [Cloudflare MCP](Packages-mcp-cloudflare.md). |
| Desktop authority | [Screen capture](Packages-screen.md). |
| Compatibility | [MCP compatibility and stdio](Packages-mcp-compat.md). |
| Portable skills | [Plugin](Packages-plugin.md): governed workflow skills for client harnesses. |

## Coverage map

All directories immediately under `packages/` and `crates/` are covered above.
The Rust protocol crate shares the [protocol page](Packages-protocol.md).
Gateway UI code at `packages/gateway/ui/workspace.html` shares the
gateway/transport discussion. Compatibility utilities and tool wrappers are
covered by their parent package rather than separate pages.

`scripts/` and `deploy/linux/` are covered in
[tooling](Development-Tooling.md) and [deployment](Deployment.md). `tests/` is
covered in [testing](Development-Testing.md).
`vendor/upstream-desktop-commander/`, `third_party/` and `LICENSES/` are
provenance inputs, not additional production packages. Repository agent overlays
are documented in tooling. Generated/local `runtime/` content is not a product
subsystem.

The manifests in `package.json`, `packages/*/package.json` and `Cargo.toml` are
the package/version sources; `scripts/check-version-sync.mjs` enforces
alignment. Per-package file counts below were measured on 2026-11-09 at
`1f75f588` and are inventory ratios, not coverage.
