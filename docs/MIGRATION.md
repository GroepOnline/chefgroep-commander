# Commander migration contract

ChefGroep Commander must remain movable between releases and machines without making the vendor runtime the rollback mechanism or copying a device identity by accident.

The [vendor ancestor preservation audit](audit/2026-09-14-vendor-ancestor/README.md)
records the tested Herdr client-detach sequence, the unsafe unprepared path and
the remaining live stdio ownership boundary on Jan/AWS. Its retirement decision
is denied; the disposable result does not authorize stopping existing workloads.

## What is portable

- immutable runtime release artifact, pinned by Git SHA + SHA-256;
- first-party config under `~/.config/chefgroep-commander`;
- durable first-party state under `~/.local/state/chefgroep-commander`;
- explicit secret-bearing files only when `--include-secrets` and `--restore-secrets` are both used;
- previous first-party release for instant symlink rollback.

Live PTYs/processes are device-local runtime state and are not migrated as running processes. Their durable ledger/evidence may be exported only from a quiesced service. Vendor OAuth/device tokens are never imported into the first-party identity model.

The [Jan/AWS recovery investigation](audit/2026-09-14-vendor-recovery-gate.md)
demonstrates this boundary with disposable native jobs and a real Herdr PTY.
It also found live workloads beneath vendor process trees outside the named
vendor system services. Ancestry alone does not establish a live dependency. Service state alone is therefore insufficient for retirement safety;
qualify the relevant process owners, descendants and recovery behavior before
changing an existing runtime.

## Release migration

1. CI/platform builds `scripts/build-native-release-artifact.sh <sha>` from the exact Git commit. Development may still build the source-only compatibility bundle with `build-release-artifact.sh`.
2. Verify/stage production artifacts with `install-artifact.sh --artifact=... --sha256=... --expected-sha=... --require-native --apply`.
3. Canary without cutover. `current` remains unchanged until `--activate`; native binary target and SHA-256 are verified before staging.
4. Activate atomically. `COMMANDER_COMMANDERD_BIN` is normalized to `$COMMANDER_INSTALL_ROOT/current/bin/commanderd`, and the old `current` becomes `previous`.
5. Roll back with `rollback.sh --to=previous --apply --restart`. The `current/bin/commanderd` indirection follows the selected native release; rollback to a source-only compatibility artifact removes the native setting. Vendor rollback remains `--to=vendor` while the vendor canary exists.

## Fleet inventory (CHE-200)

`install-artifact.sh --apply` records the verified tarball SHA-256 in
`$COMMANDER_INSTALL_ROOT/releases/<sha>.artifact.sha256` (owner-only, beside the release, never
inside the byte-identical tree). A later install of the same SHA with a different tarball digest fails
closed. That record is what lets the fleet answer "which digest runs where"; releases staged before this
record existed report `artifact_digest_source: missing` and count as digest drift until reinstalled from
the immutable artifact.

`deploy/linux/inventory-probe.mjs` is the read-only on-device probe (Node >= 22 builtins only). It
reports the current/previous release SHA, manifest version, recorded artifact digest, configured
`COMMANDER_DEVICE_ID`, the `/healthz` device id and runtime mode on the configured private bind, user
service state and whether vendor Desktop Commander is running. It never starts, stops or reconfigures
anything and never prints the config file itself.

`scripts/fleet-inventory.mjs` pipes that probe to every device declared in a `fleet/v1` file and
writes a `fleet-inventory/v1` report (`docs/fleet-inventory.schema.json`) built from
`fleet-assignment/v1` entries:

```bash
node scripts/fleet-inventory.mjs \
  --fleet fleet.json \
  --desired-version 0.2.3 \
  --desired-sha <40hex merge commit> \
  --desired-digest <64hex tarball sha256> \
  --rollback-sha <40hex previous release> \
  --out docs/audit/fleet-inventory-latest.json
```

```json
{
  "schema_version": "fleet/v1",
  "rings": ["canary", "batch", "fleet"],
  "devices": [{ "device_id": "dev-jan", "target": "jan", "ring": "canary", "label": "jan · Linux" }]
}
```

The default transport is `fleet-ssh bash {target} node --input-type=module -` with the probe source
on stdin; `--probe-cmd` overrides it and `--local` probes this machine. Rules the report enforces:
unreachable devices are `offline` exceptions and never converge; `device_id` is the declared identity
and a device that reports another id is `identity_mismatch` (hostname is a label); a matching source SHA
without a matching recorded digest is `digest_drift`, not compatibility success; vendor Desktop
Commander still running on a converged device blocks promotion; a ring's `entry_allowed` is false until
every earlier ring is fully on the desired identity with nothing blocked. Exit code `2` means promotion
is blocked somewhere. The report observes; it does not authorize activation or retirement (CHE-196).

Installed files and the running gateway are separate observations. `/healthz` adds `release`
with the source SHA, version and native binary digest verified when that gateway starts. This
identity comes from the loaded gateway's own release directory and stays fixed until restart.
Source checkouts, missing manifests and binaries outside that release return `release: null`.
Promotion requires this startup identity to match both the manifest and the SHA in the installed
release path. Switching `current` without restarting cannot count as an activated release.
Older gateways without this evidence remain visible but cannot pass the promotion gate.

Probe manifest, digest and config reads reject symlinks, special files and oversized input.
Vendor detection errors remain unknown; only a successful no-match result proves absence.
Malformed native health flags never become positive evidence.

## Host migration

Export while first-party is stopped: `export-state.sh --output=state.tar.gz`. Import defaults to `replacement-device`, which removes `COMMANDER_DEVICE_ID` and `COMMANDER_SESSION_ID` so a second machine cannot impersonate the original. Use `--mode=same-device` only for disaster recovery of the same logical device.

The target host never needs a GitHub token: an authenticated control plane fetches the immutable artifact and transfers it over an approved private channel. Public SSH/Funnel is not part of the migration contract.

## Update awareness

`deploy/linux/update.sh` is the device-side entrypoint:

- `--check` compares `current/release-manifest.json` with the latest GitHub
  Release through authenticated `gh`, which also reads `GH_TOKEN`/`GITHUB_TOKEN`
  (the repo is private, so anonymous checks
  fail closed as `unknown`). Lookup is bounded so a hung client cannot stall
  `doctor.sh`. Only a tarball named for this host's native target counts.
  Exit `0` = current, `3` = update available, `4` = unknown (including a
  foreign-arch or ambiguous release). `doctor.sh` reports the same as
  `update_status=`.
- `--apply` downloads the latest tarball plus its `.sha256` sidecar, verifies
  the digest and hands off to `install-artifact.sh --require-native --apply
  --activate`. Rollback stays `rollback.sh`.

**Auto-update is opt-in and off by default.** `--apply` additionally requires
the caller to export `COMMANDER_AUTO_UPDATE=1` (or pass a one-shot `--confirm`).
The apply script activates the release on disk; it does not restart the running
daemon. Follow the canary runbook to verify running identity separately.
Rationale: Commander's release contract is immutable artifacts with explicit
canary/rollback promotion (`docs/RELEASE.md`, `docs/CANARY.md`); a device
silently chasing `releases/latest` would bypass both. The opt-in daily
`chefgroep-commander-update-check.timer` (deployed disabled) only *checks* and
logs. User-scope activation installs missing unit files only when the artifact
contains the complete update-check feature; existing masks and identical units
are preserved. Unexpected unit drift blocks activation without overwriting
operator files. Timer enablement is unchanged. When activation preserved a
mask, first run `systemctl --user unmask chefgroep-commander-update-check.service
chefgroep-commander-update-check.timer` and rerun activation so the missing unit
files are installed.

Before opting in, make sure `gh` can read this private repository from the
user service, not just from your terminal. The service runs `update.sh --check`
directly: a `GH_TOKEN` or `GITHUB_TOKEN` exported only in an interactive shell
is not inherited. Use an existing `gh` login available noninteractively to the
service account, or have your credential manager supply a read-only release
credential through the unit’s optional `~/.config/chefgroep-commander/env`
file. Keep that file readable only by its owner; never put tokens in the unit
or repository. Without service authentication, the result is `unknown`, not
“up to date.” To opt in to daily checks on that account, run
`systemctl --user daemon-reload` and
`systemctl --user enable --now chefgroep-commander-update-check.timer`.
Staging an artifact alone does not install these units; hosts owned by a system
unit do not get a second user-level schedule. The daemon itself never phones GitHub — the README's
zero-unexpected-callback property is unchanged.
