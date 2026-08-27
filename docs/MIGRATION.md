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

1. Build `scripts/build-release-artifact.sh <sha>`.
2. Verify/stage with `install-artifact.sh --artifact=... --sha256=... --expected-sha=... --apply`.
3. Canary without cutover. `current` remains unchanged until `--activate`.
4. Activate atomically; the old `current` becomes `previous`.
5. Roll back with `rollback.sh --to=previous --apply --restart`, or stop only first-party with `--to=vendor` while the vendor canary still exists.

## Host migration

Export while first-party is stopped: `export-state.sh --output=state.tar.gz`. Import defaults to `replacement-device`, which removes `COMMANDER_DEVICE_ID` and `COMMANDER_SESSION_ID` so a second machine cannot impersonate the original. Use `--mode=same-device` only for disaster recovery of the same logical device.

The target host never needs a GitHub token: an authenticated control plane fetches the immutable artifact and transfers it over an approved private channel. Public SSH/Funnel is not part of the migration contract.
