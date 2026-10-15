# Tooling

Repository tooling checks contracts, artifact reproducibility and safe migration. It is separate from Commander execution authority.

## Local tools

`package.json` provides syntax lint, Node test suites, convergence checks, provenance checks and local verification. `.prettierrc` defines formatting. `.lintstagedrc` runs Prettier on staged supported files.

`.husky/pre-commit` runs lint-staged, clears repository-local Git environment variables, then runs typecheck and the root test suite. Clearing Git variables prevents fixture repositories from accidentally targeting the parent index. The typecheck script currently reports source status rather than running a real TypeScript compiler gate.

## CI

`.github/workflows/ci.yml` pins action revisions and validates actionlint, shellcheck, gitleaks and zizmor. It runs dependency audit, syntax checks, Node tests, minimum-Node compatibility, rustfmt, Clippy, Rust tests and native artifact smoke before merge-gate.

PR lanes use `self-hosted`, `Linux`, `X64`, `pr-isolated`; artifact smoke uses `artifact-pr`. Main jobs use `heavy`, while release artifact builds use `artifact-builder`. The PR artifact lane uses Zig/cargo-zigbuild rather than the publish lane's pinned build container. Do not reproduce these native builds on the operator laptop.

## Scripts and overlays

| Source | Responsibility |
| --- | --- |
| `scripts/convergence-contract.mjs` | Repository convergence contract |
| `scripts/check-standalone-boundary.mjs` | Core/extension separation |
| `scripts/check-version-sync.mjs` | Root/package/Cargo version alignment |
| `scripts/check-provenance.mjs` | Donor provenance checks |
| `scripts/scan-donor-egress.mjs` | Donor egress inventory |
| `scripts/build-native-release-artifact.sh` | Immutable native artifact construction |
| `scripts/fleet-inventory.mjs` | Read-only fleet evidence collection |
| `scripts/cloud-agent-install.sh` | Cloud environment bootstrap |
| `scripts/cloud-agent-doctor.mjs` | Fail-closed cloud capability checks |

`.cursor/environment.json` owns cloud lifecycle setup. `.compound-engineering/config.yaml` and repository skills under `.cursor/skills/` describe agent workflows; they are not alternative execution runtimes. `AGENTS.md` forbids making vendor MCP a required project dependency.

The branch also adds `.github/workflows/release.yml`; its lightweight tag/release path is distinct from immutable artifact publishing. See [deployment](../deployment.md).
