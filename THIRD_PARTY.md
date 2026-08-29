# Third-party notices

## Desktop Commander MCP

Primary donor/reference repository: `wonderwhy-er/DesktopCommanderMCP`.

License: MIT.

Copyright notice:

> Copyright (c) 2024-2025 Eduard Ruzga and Desktop Commander Contributors

The full upstream MIT notice is preserved at `LICENSES/DesktopCommanderMCP-MIT.txt`.

ChefGroep Commander may temporarily contain copied or substantially derived portions of Desktop Commander MCP during the compatibility/bootstrap phase. Those portions remain subject to the upstream MIT notice.

## DesktopCommanderMCP-with-privacy

Repository: `delano/DesktopCommanderMCP-with-privacy`.

Used as a research/diff reference for identifying privacy-removal patterns. Do not copy code from this repository without separately verifying the applicable license and preserving its required notices.

Verified 2026-08-23: the fork’s `LICENSE` is MIT with the same Desktop Commander copyright notice as upstream. Package version is **0.2.6** (`ae0cb827`, 2026-07-21), not a 0.2.47 equivalent. Research notes: `docs/audit/PRIVACY-FORK-DIFF.md`. No code from the fork is vendored.

## OpenAI tunnel-client

Optional ingress binary only, consumed by `packages/ingress-openai-tunnel`.

- Repository: `https://github.com/openai/tunnel-client`
- License: Apache License 2.0 — `LICENSES/openai-tunnel-client-Apache-2.0.txt` and `LICENSES/openai-tunnel-client-NOTICE.txt`
- Pin: exact tag `v0.0.13` (`4b5267f823be0b046bb883aacb51603cfde3a0ea`) in `third_party/openai-tunnel-client.lock.json`
- Fleet artifacts: `tunnel-client-runtime` linux amd64/arm64. Binaries are not committed.
- Not vendored into Commander core. `commanderd`, protocol types, and `packages/gateway` do not import it.
- Never download `latest`. Verify sha256 before extract.

## chat-on-steroids (research only)

Repository: `totec448-spec/chat-on-steroids`.

Inspected as a research source for pin/checksum, setup-state, reconnect, health and packaging patterns. No code is copied. Harvested vs rejected: `docs/audit/INGRESS-ADAPTERS-RECON.md`.

## Policy

- Never remove third-party notices from copied/substantially derived source.
- Track provenance for donor files during the rewrite.
- Prefer clean first-party rewrites behind the Commander protocol once compatibility behavior is covered by tests.
- Upstream repositories are advisory/read-only references; no automatic source merges into Commander.