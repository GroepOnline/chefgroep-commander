# Recon — optional OpenAI Secure MCP Tunnel ingress (docs + pin)

Date: 2026-08-27
Historical baseline examined: `origin/main` @ `24ad7cf766fdfa1f06eb6d0f3d698ab1a7354caf`
Current PR base: `origin/main` @ `6dfa71c6ddfbf06bd57953457a8c4e66387bacca`
Lane: docs + supply-chain pin only. No adapter runtime.

## Open PRs / branches left untouched

| PR | Issue | Branch | Action |
| --- | --- | --- | --- |
| #16 | CHE-190 | `joep12/che-190-daytona-provider-foundation` | not touched |
| #17 | CHE-202 | `joep12/che-202-commander-screen-capture-first-party-waylandx11-screenshot` | not touched |
| #19 | CHE-203 | `joep12/che-203-commanderd-native-process` | not touched |

Other remote heads exist (`joep12/che-16x…`, fleet/tailscale/task branches). This lane branched from `origin/main` only.

## Historical origin/main recon @ 24ad7cf

The absence finding below is a historical observation of the `24ad7cf` snapshot,
not a claim about the current PR base. Since then, `origin/main` @ `6dfa71c`
has landed the optional ingress runtime from CHE-195, including
`packages/ingress`, `packages/ingress-openai-tunnel`, and
`deploy/linux/chefgroep-commander-ingress-openai.service`.

Read: `AGENTS.md`, `README.md`, `docs/ARCHITECTURE.md`, `SECURITY.md`, `ROADMAP.md`, `CANARY.md`, `docs/adr/ADR-0001`, `ADR-0002`, `ADR-0006`, `docs/protocol/v1.md`, `docs/audit/CHE-167-CHATGPT-HTTP.md`, `packages/gateway`, `packages/mcp-compat`, `tests/gateway`, `crates/commanderd`.

Findings:

- At the historical `24ad7cf` snapshot there was **no** `tunnel-client` implementation, `packages/ingress-*`, OpenAI control-plane client, or vendored OpenAI binary. This does **not** describe current `origin/main` @ `6dfa71c`, which now contains the optional ingress package and unit named above.
- `packages/gateway` is the Streamable HTTP MCP facade (`POST /mcp`, loopback bind, ChatGPT CORS). Tests in `tests/gateway/`.
- `packages/mcp-compat` is the local stdio compatibility facade. Not a ChatGPT path.
- `commanderd` (`crates/commanderd`) depends on `chefgroep-commander-protocol`, `libc`, `serde`, `serde_json` only. **No OpenAI crate, module, or network client.**
- ADR-0006 currently names Cloudflare as the later public ChatGPT URL. ADR-0002 keeps Tailscale as gateway-to-device and forbids public daemon ports.
- CHE-167 audit explicitly deferred Cloudflare public edge. CHE-195 wants direct ChatGPT MCP first-class; this lane documents one optional private-ingress way to do that without making OpenAI required.

## openai/tunnel-client inspect (pinned)

Exact release: **`v0.0.13`** (published 2026-08-26). Source SHA `4b5267f823be0b046bb883aacb51603cfde3a0ea`. Machine-readable pin: `third_party/openai-tunnel-client.lock.json`.

Useful upstream facts (not copied as runtime):

| Topic | Upstream fact used by Commander docs |
| --- | --- |
| Architecture | Customer agent outbound-long-polls OpenAI; MCP server stays private; no inbound firewall rule for MCP. |
| Onboarding | Restricted runtime key with Tunnels **Read + Use**; admin key is not the daemon key; `MCP_SERVER_URL` or stdio bind. |
| Permissions | Organization-level tunnel Read / Manage / Use. Connector discovery needs the client running. |
| Configuration | `CONTROL_PLANE_API_KEY`, `CONTROL_PLANE_TUNNEL_ID`, `MCP_SERVER_URL`; health on loopback. |
| Deployment | Docker / k8s sidecar / systemd; required egress `api.openai.com:443` `/v1/tunnels/*`. |
| Troubleshooting | `/healthz` = live, `/readyz` = ready; doctor is local preflight, not Platform UI auth. |
| Protocol | `GET /v1/tunnels/{id}/poll`, `POST /v1/tunnels/{id}/response`; MCP JSON-RPC forwarded privately. |
| Checksum / provenance | Per-ZIP SHA-256, SPDX 2.3 sidecars, license sidecars, Sigstore SLSA provenance bundle. Linux `amd64` and `arm64` both exist. |

Fleet pin flavor: **`tunnel-client-runtime`** linux-amd64 + linux-arm64. Full client and `runtime-cloudflared` are recorded as rejected-for-this-adapter.

Binaries are **not** committed. Repo convention vendors the Desktop Commander *source* snapshot, not third-party binaries.

## Harvested vs rejected vs chat-on-steroids

Research source: `https://github.com/totec448-spec/chat-on-steroids` @ `e254b954eb6570c52f2e7cc059700deff1214a9b`. It is **not** a donor and is **not** vendored.

### Harvested (patterns only)

| Pattern | Where they do it | How Commander will use it |
| --- | --- | --- |
| Exact pin + SHA-256 per OS/arch | `scripts/packaging-versions.mjs` (`TUNNEL_CLIENT.version`, never `latest`) | `third_party/openai-tunnel-client.lock.json`; fail closed on checksum mismatch |
| Explicit binary path > pinned copy > PATH fallback | README + `locate.ts` | Later runtime: configured path, then verified pin; never unpinned `latest` |
| Architecture-specific artifacts | Per-target zip; error if platform/arch missing | Fleet requires linux amd64 **and** arm64; do not substitute darwin/windows |
| Setup as an observed state machine | `src/main/connection.ts`: local MCP up → tunnel up → connected; hops complete only when observed | Later UX/runbook: gateway `/healthz` then adapter `/readyz` then ChatGPT connector |
| Serialized connect/disconnect | lifecycle queue + generation counter so stale reports cannot resurrect a replaced tunnel | Later supervisor: one generation per start; stop must wait for the process tree |
| Reconnect / health beyond `/readyz` | `src/main/tunnel/health.ts`: `/readyz` stays green through an outage; last successful poll timestamp from `/metrics` is the live proof | Docs: Commander health ≠ OpenAI poll health; adapter readiness is separate |
| Adapter isolation | MCP server knows nothing about tunnels; openai vs cloudflared are functions in `tunnel/index.ts` | ADR-0007: gateway is MCP; ingress adapters are optional and swappable |
| Packaging checksums | Release `SHA256SUMS.txt`; verify before run | Snapshot `third_party/openai-tunnel-client.SHA256SUMS.txt` |
| Cloudflare as a *different* adapter | openai outbound-only vs cloudflared public URL | Same split in ADR-0007 |

Their pin at that commit is `v0.0.12`. Commander pins **`v0.0.13`**, the exact current non-prerelease as of 2026-08-27, not their older tag and not `latest`.

### Rejected (do not copy)

| Rejected | Why |
| --- | --- |
| Broad OS-user authority (`exec_command` as the logged-in user, "Core fully enabled" defaults) | Commander authorization is capabilities + `allowedDirectories` fail-closed (ADR-0003), not "your Windows login" |
| Browser augmentation / Chrome extension | Not Commander. Observing `chatgpt.com` is not an ingress adapter |
| ChatGPT tab automation, Compact & Resume, worker chats | Explicitly out of scope; CHE-195 says Work/browser is not the first-class path |
| Windows-specific product architecture (Desktop connector, screen/mouse/keyboard/clipboard as a second MCP app) | Linux fleet first; screen capture is a different lane (CHE-202, do not mix) |
| Their tool catalog (`read`, `find`, `apply_patch`, `exec_command`, `agents`, `observe`, `computer`) | Commander tools are protocol primitives (`machine.run`, `machine.task`, …) |
| Bundling `cloudflared` inside the OpenAI adapter | Cloudflare is a separate adapter |
| Bundling ripgrep | ADR-0004 |
| Electron tray app as Commander | `commanderd` + gateway |
| `releases/latest` download URLs | Forbidden pin policy |
| Using tunnel-client as the MCP server | Gateway remains the MCP server |

## Security / egress assessment (this lane)

- **No new runtime network calls** land in this PR. Lockfile + docs only.
- If a later lane *enables* the adapter: expected egress is outbound HTTPS to `api.openai.com:443` `/v1/tunnels/*` (and `mtls.api.openai.com` only if control-plane mTLS is configured). That must be allowlisted as *optional adapter egress*, not treated as unexpected donor telemetry.
- MCP payloads then traverse OpenAI. Strict-local-auth (no bearer/tool content leaving ChefGroep) is **not** provided by this adapter; use direct/private Streamable HTTP or stdio instead.
- `commanderd` still has no public inbound port and no OpenAI library.
- Secrets (`CONTROL_PLANE_API_KEY`) must not be copied into child job environments.

## Not this PR

- Go/TS adapter runtime, systemd unit, supervisor, reconnect implementation
- Tests beyond lockfile/docs schema sanity
- Fetching or committing the ZIP binaries
- Fleet enablement or ChatGPT connector cutover
