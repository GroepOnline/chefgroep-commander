# Commander migration contract

ChefGroep Commander must remain movable between releases and machines without making the vendor runtime the rollback mechanism or copying a device identity by accident.

## What is portable

- immutable runtime release artifact, pinned by Git SHA + SHA-256;
- first-party config under `~/.config/chefgroep-commander`;
- durable first-party state under `~/.local/state/chefgroep-commander`;
- explicit secret-bearing files only when `--include-secrets` and `--restore-secrets` are both used;
- previous first-party release for instant symlink rollback.

Live PTYs/processes are device-local runtime state and are not migrated as running processes. Their durable ledger/evidence may be exported only from a quiesced service. Vendor OAuth/device tokens are never imported into the first-party identity model.

## Release migration

1. CI/platform builds `scripts/build-native-release-artifact.sh <sha>` from the exact Git commit. Development may still build the source-only compatibility bundle with `build-release-artifact.sh`.
2. Verify/stage production artifacts with `install-artifact.sh --artifact=... --sha256=... --expected-sha=... --require-native --apply`.
3. Canary without cutover. `current` remains unchanged until `--activate`; native binary target and SHA-256 are verified before staging.
4. Activate atomically. `COMMANDER_COMMANDERD_BIN` is normalized to `$COMMANDER_INSTALL_ROOT/current/bin/commanderd`, and the old `current` becomes `previous`.
5. Roll back with `rollback.sh --to=previous --apply --restart`. The `current/bin/commanderd` indirection follows the selected native release; rollback to a source-only compatibility artifact removes the native setting. Vendor rollback remains `--to=vendor` while the vendor canary exists.

## Host migration

Export while first-party is stopped: `export-state.sh --output=state.tar.gz`. Import defaults to `replacement-device`, which removes `COMMANDER_DEVICE_ID` and `COMMANDER_SESSION_ID` so a second machine cannot impersonate the original. Use `--mode=same-device` only for disaster recovery of the same logical device.

The target host never needs a GitHub token: an authenticated control plane fetches the immutable artifact and transfers it over an approved private channel. Public SSH/Funnel is not part of the migration contract.
