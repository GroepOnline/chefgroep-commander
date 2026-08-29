# OpenAI tunnel-client pin — v0.0.13

Status: pinned 2026-08-27 for the optional OpenAI ingress adapter (ADR-0007).
Machine-readable copy: `third_party/openai-tunnel-client.lock.json`.

## Pin

| Field | Value |
| --- | --- |
| Repository | [`openai/tunnel-client`](https://github.com/openai/tunnel-client) |
| Tag | `v0.0.13` (exact; never `latest`) |
| Source commit | `4b5267f823be0b046bb883aacb51603cfde3a0ea` |
| Annotated tag object | `0db92ee8943dd4b89d3310d854c699eab775177b` |
| Commit date | 2026-08-26T19:46:51Z |
| Release published | 2026-08-26T20:04:23Z |
| License | Apache-2.0 |
| Copyright | Copyright 2026 OpenAI |
| License snapshot | [`LICENSES/openai-tunnel-client-Apache-2.0.txt`](../../LICENSES/openai-tunnel-client-Apache-2.0.txt) |
| NOTICE | [`LICENSES/openai-tunnel-client-NOTICE.txt`](../../LICENSES/openai-tunnel-client-NOTICE.txt) |
| Fleet flavor | `tunnel-client-runtime` |
| Fleet architectures | linux `amd64`, linux `arm64` (both published on this tag) |

Evidence:

```text
git ls-remote
  refs/tags/v0.0.13     -> 0db92ee8943dd4b89d3310d854c699eab775177b (annotated tag)
  refs/tags/v0.0.13^{}  -> 4b5267f823be0b046bb883aacb51603cfde3a0ea (commit)

SHA256SUMS.txt (release asset)
  06886920f19537b77b8087bd4f534f0126e6c139f1ab452428ab8db2bf6a2769  tunnel-client-runtime-v0.0.13-linux-amd64.zip
  33c5ca6f5e310162e8e2c3351408a363b6080978e584a5e47dfafe044173f07e  tunnel-client-runtime-v0.0.13-linux-arm64.zip
```

Checksum manifest snapshot: `third_party/openai-tunnel-client.SHA256SUMS.txt`.
Public URL manifest snapshot: `third_party/openai-tunnel-client.PUBLIC_URLS.txt`.
Sigstore provenance bundle: `tunnel-client-v0.0.13-provenance.sigstore.json` (SHA-256 `23223ccc3136ec4437f231a8d905062d3ac12ce345e962d295a3dc61da79abe7`; omitted from `SHA256SUMS.txt` by upstream design).

## Why this flavor / these archs

ChefGroep fleet is Linux amd64 and arm64. Those ZIPs exist on `v0.0.13`; this pin does not substitute darwin/windows or a missing arch.

`tunnel-client-runtime` is the run-only binary (`run` + `--help`/`--version`) that talks to an existing `MCP_SERVER_URL`. Commander already has `commander-gateway`. The full `tunnel-client` ZIP is onboarding/admin/Codex-plugin surface. `tunnel-client-runtime-cloudflared` pulls Cloudflare into this adapter; Cloudflare is a different adapter.

## Binary policy

Do **not** commit the ZIP or extracted binary. Desktop Commander is vendored as source because it is the bootstrap donor. `tunnel-client` is an optional third-party sidecar fetched later against this lockfile.

A later ingress lane must:

1. download the exact GitHub (or recorded CDN) URL for the host triple;
2. verify SHA-256 against this lockfile **and** `SHA256SUMS.txt`;
3. refuse `latest`, Homebrew floating, and GHCR `:latest`;
4. fail closed if the host OS/arch is not in `fleet.required_triples`.

## Rejected moving pins

- `v0.0.13-dev` (prerelease)
- `v0.0.12` (chat-on-steroids' older packaging pin)
- GHCR `ghcr.io/openai/tunnel-client:latest` / `:0.0`
- `brew install openai/tools/tunnel-client` without pinning the formula version to `v0.0.13`
