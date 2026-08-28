# CHE-215 platform-native immutable artifacts

Issue: CHE-215. Stacked after CHE-214 runtime health diagnostics.

## Artifact profiles

`build-release-artifact.sh` keeps the deterministic schema-v1 source bundle for development and compatibility tests. A schema-v1 bundle is not accepted by `install-artifact.sh --require-native`.

`build-native-release-artifact.sh` archives the exact requested Git SHA into an isolated build tree, builds `commanderd --release --locked`, smoke-runs the binary, and packages a schema-v2 `runtime-native-tar-gzip-v2` artifact. The manifest records Git SHA/tree, source epoch, native target, `bin/commanderd`, binary SHA-256 and Rust/Cargo toolchain strings. Packaging is content-addressed by the outer SHA-256 and internal `SHA256SUMS`.

## Activation and rollback

The installer rejects missing/non-executable binaries, manifest/binary digest mismatches, wrong host targets and source-only artifacts when `--require-native` is requested. It does not build Rust code on the target host.

Activation preserves unrelated config, including blank lines, via temp+fsync+rename env rewrite. `COMMANDER_COMMANDERD_BIN` is normalized to `$HOME/.local/share/chefgroep-commander/current/bin/commanderd`, matching the hardcoded unit `ExecStart`. A diverging `COMMANDER_INSTALL_ROOT` fail-closes on `--apply` instead of writing a binary path the unit will not exec. Manifest parsing uses named `key=value` fields so extra stdout cannot silently shift validation.

## CI contract

The immutable-artifact workflow builds the exact PR/source SHA twice on the approved Linux X64 heavy runner, compares artifact SHA-256 files, verifies schema v2 metadata, and runs the installer with `--require-native` in dry-run mode before upload. No runtime download of an unpinned binary is used.
