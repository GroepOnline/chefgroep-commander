# Commander complete release: server, web, MCP, plugin, docs and graph

**Source authority:** [GroepOnline/chefgroep-commander](https://github.com/GroepOnline/chefgroep-commander). Release publication, product deployment and ChatGPT account authorization are distinct acceptance steps.

## Mandatory artifacts for one immutable version

The trusted release publisher must produce the entire matrix for both `x86_64-unknown-linux-gnu` and `aarch64-unknown-linux-gnu`, or fail before creating a GitHub Release:

| Component | Artifact | Installed capability |
|---|---|---|
| Native server | `chefgroep-commander-<sha12>-<target>.tar.gz` | `commanderd`, gateway, service scripts, native search, audited workspace execution, installer and rollback |
| Operator Web | `chefgroep-commander-web-<sha12>-<target>.tar.gz` | Authenticated device/workspace UI via `bin/commander-web` |
| MCP gateway | `chefgroep-commander-mcp-<sha12>-<target>.tar.gz` | Streamable HTTP `/mcp` service via `bin/commander-mcp` |
| ChatGPT client | `chefgroep-commander-plugin-vX.Y.Z.tar.gz` AND `.zip` | Portable skills, `plugin.json`, `mcp.json`, Codex compatibility and optional registered App ID |
| Documentation | `chefgroep-commander-docs-vX.Y.Z.tar.gz` | Full private `docs/`, `wiki/`, Markdown Code Graph, DOT, JSON and interactive HTML graph |
| OCI | `release-image.json` | Verified two-platform image digest |
| Inventory | `release-index.json` | Exact source SHA, version, binary targets, graph fingerprint and per-asset SHA256/size |

Every tarball and ZIP carries a `.sha256` sidecar. The existing native bundles retain their per-file `SHA256SUMS` and their `commanderd_sha256` in the source-bound native release manifest. Web/MCP bundles are **independently installable, fully self-contained profiles of that same native runtime**; no new implementation of authentication or remote routing is forked into those profiles. Each profile has a `component-manifest.json` with its role, entrypoint and input runtime identity.

This is a private product artifact contract. It does not automatically install or publish anything into the ChatGPT Plugin Directory.

## Install or extract

Use the existing native installer `deploy/linux/install-artifact.sh` with its expected source SHA, checksums and architecture validation. For manual offline inspection, extract into a dedicated directory:

```sh
sha256sum -c chefgroep-commander-web-<sha12>-<target>.tar.gz.sha256
mkdir -p /opt/commander-web/release
tar -xzf chefgroep-commander-web-<sha12>-<target>.tar.gz -C /opt/commander-web/release
(cd /opt/commander-web/release && sha256sum -c SHA256SUMS)
# Set approved private OAuth/bearer settings, device ID, workspaces and private port before starting.
COMMANDER_PORT=18791 /opt/commander-web/release/bin/commander-web
```

For the separate MCP package, use `-mcp-` with the same target and call `bin/commander-mcp`. Web sets `COMMANDER_CONNECT_UI=1`; MCP sets `COMMANDER_CONNECT_UI=0` and `COMMANDER_APP_UI=0`. Both launch `packages/gateway/src/cli.mjs` and share that gateway's native runtime and authorization model. The operator web is served by this existing gateway, **not by an invented independent server**. Their processes must use distinct private ports if co-deployed.

The gateway defaults to a loopback bind. Configure the approved authenticated ingress for remote clients. Never put OAuth bearer tokens, secrets, cookie values, public reverse-proxy bypasses or device credentials inside packages. `GET /healthz = 200` does **not** establish a successful authenticated `/mcp` handshake, remote device route or web session.

## Documented graph and source identity

Read `docs/graph/agent-graph.html` locally for the offline interactive explorer. `agent-graph.json`, `.dot`, `wiki/Code-Graph.md` and `wiki/Agent-Graph.md` are generated from tracked source; they represent static declarations, **not** current fleet health. The publisher must run `node scripts/generate-agent-graph.mjs --check` against the tagged source and preserve the graph `input_sha256` in `release-index.json` and `release-docs-manifest.json`. Do not publish private graph details on unauthenticated hosting.

## Publisher contract

1. Tag a reviewed commit on protected `main` and dispatch `.github/workflows/release-artifact.yml` with the explicit `release_tag`. The source SHA must be bound to that tag before tag-owned scripts run.
2. Verify two native tarballs, binary hashes, glibc/ABI, pinned locked dependencies, reproducibility, installer dry-run and both OCI image manifests **before publishing**.
3. Build Web/MCP profile archives from the same verified native tarballs. Build plugin ZIP from the same verified plugin tarball. Build docs from `git archive <exact SHA>`. Reject missing or foreign-target bytes, incomplete codegraphs, bad checksum sidecars, version mismatches, unknown tarballs and reused output names.
4. Verify the entire release index. Attest tarballs, plugin ZIP, release index and OCI image; upload one all-or-nothing GitHub Release asset set. No silently partial release.
5. Separately validate runtime install, rollback, web OAuth, MCP initialize/tools/list, scoped safe read, explicit device route, native daemon, user-facing UI, iOS Safari and native iOS. Maintain negative capability/authorization tests. None of these are implied by package creation.
6. Keep the registered workspace plugin and `.agents/plugins/marketplace.json` as separate distribution authorities; release bundles are the **canonical source artifact**, but a Plugin Creator update and Marketplace sync must be authenticated and read back before claimed.

## Overlapping active branches

The product UX, user-centric web and mobile acceptance design are developed in [Commander PR #216](https://github.com/GroepOnline/chefgroep-commander/pull/216). The source-derived graph refresh is [PR #220](https://github.com/GroepOnline/chefgroep-commander/pull/220). Plugin OAuth/CIMD and registered app-ID normalization are [PR #221](https://github.com/GroepOnline/chefgroep-commander/pull/221) and [PR #211](https://github.com/GroepOnline/chefgroep-commander/pull/211). A release may claim those functions only if their actual commits are ancestors of its immutable tag. Avoid editing their source branches as part of the release-package wiring.

UDO remains completely excluded until explicitly reactivated.
