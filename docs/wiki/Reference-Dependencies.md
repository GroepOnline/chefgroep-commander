# Dependencies

Core execution uses Node built-ins and a small Rust workspace. Provider and diagnostics SDKs are optional runtime integrations even though their packages are present in the root lockfile.

## Node dependencies

`package.json` declares 4 production dependencies and 4 development dependencies. `package-lock.json` contains the full resolved tree; record counts measure installed locations, not unique projects or loaded runtime modules.

| Dependency | Declared version | Role |
| --- | --- | --- |
| @daytona/sdk | 0.207.0 | Opt-in provider composition. |
| @sentry/node | 10.76.2 | Opt-in privacy-bounded synthetic diagnostics. |
| braces | 3.0.3 | Pinned transitive-dependency repair. |
| posthog-node | 5.38.0 | Opt-in fixed initialization event. |
| husky | ^9.1.7 | Git hook setup. |
| lint-staged | ^17.4.1 | Staged formatting. |
| prettier | ^3.9.6 | Source formatting. |
| yaml | ^2.9.0 | Manifest/config parsing for tooling. |

`packages/mcp-compat/package.json` now declares no runtime dependencies; the earlier donor-facade dependency set was removed with the retained TypeScript server's slimming. Dependency declarations are not evidence of an npm workspace-wide build or of required donor hosted services.

Node 22.22.1+ with FTS5 is the product minimum. The gateway and compatibility package manifests still contain lower local engine declarations; use the root/CI contract, not those looser declarations. SQLite is Node's built-in module, not another application database service.

## Rust dependencies

`crates/commanderd/Cargo.toml` declares one local protocol dependency plus six external dependencies: getrandom, libc, regex, serde, serde_json and sha2. `Cargo.lock` resolves them. `crates/protocol/Cargo.toml` has no external dependencies.

`rust-toolchain.toml` pins 1.98.0 with rustfmt and Clippy. The Cargo workspace's rust-version 1.81 is an MSRV declaration, not the selected validation toolchain. Approved native build lanes also use pinned Zig/cargo-zigbuild or a pinned container, as defined in CI.

## External and donor boundaries

The OpenAI tunnel runtime is separately pinned by `third_party/openai-tunnel-client.lock.json`; it is not commanderd code. Git and systemd are invoked by relevant workspace/deployment adapters. No external ripgrep binary is required.

`upstream.lock.json`, `THIRD_PARTY.md` and `LICENSES/DesktopCommanderMCP-MIT.txt` preserve Desktop Commander provenance. Do not infer a single repository-wide license from one crate or package manifest: gateway packages declare UNLICENSED while native workspace and donor-derived components have explicit MIT declarations.

This is an inventory, not a fresh vulnerability audit or a claim that every dependency is current. See [tooling](Development-Tooling.md), [security](Security-and-Policy.md) and [target provisioning](Feature-Target-Provisioning.md).
