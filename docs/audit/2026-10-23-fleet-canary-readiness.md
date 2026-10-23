# Fleet canary readiness — read-only inventory

Recorded 2026-10-23T13:55–13:57Z from `weg54` (Tailscale `100.69.15.106`) via
`ssh joep@<host>` read-only probes. No mutation, no service action, no vendor
interaction. This is a before-state candidate inventory for CHE-199 / issue #188
— it selects nothing and authorizes nothing.

## Hosts probed

| host                   | tailscale                     | arch    | SSH as `joep`                            | first-party gateway `:18791`                                                                               | vendor DC                                                           | unrelated workloads                                                                                  |
| ---------------------- | ----------------------------- | ------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `jan`                  | `100.81.124.47` active direct | x86_64  | ok                                       | **healthy**                                                                                                | **active**                                                          | ~5 active `actions.runner` units (chefbar, chefgroep.nl, dsh-frontend, dsh-home, opencodex)          |
| `bc-scan-arm`          | `100.68.121.19`               | aarch64 | ok                                       | **degraded** (`auth_required:true`, `release:null`, `execution_mode:compatibility`, native not configured) | active                                                              | 7 runners + user unit `chefgroep-commander.service` (system unit runs as `ubuntu`, see MIGRATION.md) |
| `bc-scan-1`            | `100.104.37.70`               | x86_64  | ok                                       | none                                                                                                       | active (system unit, `/opt/chef/desktop-commander`)                 | 0 active runners                                                                                     |
| `bc-scan-2`            | `100.65.83.86` active direct  | aarch64 | ok                                       | none                                                                                                       | active (`/opt/chef` + `npx @wonderwhy-er/desktop-commander@latest`) | 1 runner                                                                                             |
| `bc-edge-1`            | `100.125.39.88`               | aarch64 | ok                                       | none                                                                                                       | active (`npx @latest` as `ubuntu`)                                  | **hosts `bc-edge-1-commander-publisher` trusted release runner — do not disturb**                    |
| `chefgroep-1`          | `100.109.230.83`              | —       | unreachable (no joep/chefadmin/root SSH) | —                                                                                                          | —                                                                   | —                                                                                                    |
| `chef-platform-aws-01` | not on tailnet                | —       | DNS unresolved                           | —                                                                                                          | —                                                                   | —                                                                                                    |

## Jan — live release readback (before-state)

`curl http://127.0.0.1:18791/healthz` on `jan` returns:

- `service: chefgroep-commander-gateway`, `status: healthy`
- `device_id: dev_450b84a5ad2fba668a0b1b748dc67302` — matches the September
  declared canary device identity
- `release.source_sha: ac2d6247735c55a68ba5a8f03f2e0337f947a82e`,
  `release.version: 0.2.4`,
  `commanderd_sha256: 0ceb50cf798c763d6e7616c3a26b3d22bae1db6b30f8af54cd0c80144202c88b`
- runtime: `native` mode healthy, all ledgers `ok`, 0 jobs/tasks running

Vendor on `jan`: `desktop-commander-remote.service` **active**, `User=jan`,
`ExecStart=/home/jan/.npm-global/lib/node_modules/@wonderwhy-er/desktop-commander/dist/index.js remote`
(PID 3746439 plus second `dist/index.js` PID 3746469). Vendor config preserved;
no fallback path proven or disproven — client-side routing capture is still owed.

Read limits: `/home/jan/.local/share/chefgroep-commander/` is owner-only; the
`joep` probe could not read installed bytes/digest sidecars. Installed-vs-running
digest reconciliation needs a `jan`-scoped probe or operator action.

## Findings

1. **Vendor Desktop Commander is still running on every reachable host** —
   CHE-199 remains fully open; nothing retired.
2. **Vendor is floating on three hosts**: `bc-scan-2`, `bc-edge-1` and
   `bc-scan-arm` run `npm exec @wonderwhy-er/desktop-commander@latest` — an
   unpinned upstream fetch path contradicting the pinned-donor rule and the
   no-auto-update invariant. Recorded as a finding, not remediated here.
3. **`jan` runs first-party v0.2.4** — three minor versions behind published
   v0.3.3. A new canary must install the exact immutable v0.3.3 artifact before
   any vendor-off claim; the current install proves only that native mode works.
4. **`bc-scan-arm` first-party install is degraded** — compatibility execution
   mode, `release:null`, native not configured. The September aarch64 install
   never converged; it cannot serve as canary without repair.
5. **`bc-edge-1` is the trusted release-publisher host** — excluded from canary
   candidacy to protect the release lane.
6. **Runner preservation list for `jan`**: active units
   `jan-chefbar-heavy-20260917`, `jan-chefgroepnl`, `jan-dsh-frontend`,
   `jan-dsh-home`, `jan-opencodex` must survive any canary operation; runner
   units `jan-share-heavy-20260917` and `jan-chefstatus` are already dead.

## Canary candidacy (proposed, not admitted)

- **Primary: `jan`** — declared device_id matches, healthy native gateway,
  proven SSH+Tailscale path, vendor still present for a real vendor-off test.
  Requires: `jan`-user read access for digest reconciliation, exact v0.3.3
  artifact install, unrelated-runner preservation plan.
- **Not eligible**: `bc-scan-arm` (degraded install + 5 foreign-owned runners),
  `bc-scan-2` (privileged legacy runner pending isolation review per
  `docs/plans/2026-09-17-che-199-vendor-off-execution.md`), `bc-edge-1`
  (release publisher), `chef-control-az-01` (permanently retired).
- **Unknown**: `chef-platform-aws-01`, `chefgroep-1`, `gateway-*` — unreachable
  or off-tailnet today; need owner confirmation before any candidacy.

## Next evidence owed

- `jan`-user probe: installed release tree digests vs `0ceb50cf…`, config
  identity, client tool-discovery endpoints, MCP client configs for the
  `mcp.desktopcommander.app` fallback check.
- Desired-identity spec for v0.3.3 (`source_sha`, artifact + native digests)
  pulled from the published release, bound to this canary run.
- Written approval for the bounded vendor stop on `jan` only, plus rollback.

## Canary execution — 2026-10-23T20:21–20:35Z (operator-approved)

Approval: operator granted full `jan@jan` SSH + bounded vendor-stop/rollback
authority in-session. Executed from `weg54` via Tailscale.

### Exact release identity (verified end-to-end)

- source SHA `ff8f6a11a318b48fcf66c2859e56a5d80b25bb50` (tag v0.3.3)
- tarball `9f65b0b0e6ed8db7e3f49416fd169651ee0a84c5d0cbe05c4c97e6b5cde41a1b`
  = published `.sha256` sidecar
- `commanderd_sha256 7a57bae30d0acbd0f9db914e63d381538245ed4509122de062145eaf9ae87b03`
  = release-manifest + SHA256SUMS + live healthz readback

### Executed sequence (jan only; vendor config preserved)

1. Stage: `install-artifact.sh --apply` → `releases/ff8f6a11…` + digest
   sidecar; `current` still `ac2d6247`, `vendor_desktop_commander=untouched`.
2. Activate: `--activate --restart` → `current`→`ff8f6a11`, `previous`→`ac2d6247`;
   healthz `healthy / v0.3.3 / native / dev_450b84a5…`.
3. Vendor stop (bounded): `sudo systemctl stop desktop-commander-remote.service`
   → `inactive`, 0 vendor processes (was 2). Unit + config preserved.
4. Vendor-off first-party: healthz `healthy 0.3.3 native`; MCP `initialize`
   returns valid JSON-RPC on `:18791/mcp`.
5. Rollback drill: `current`→`ac2d6247` + user-unit restart → healthz
   `healthy 0.2.4 ac2d6247 native`; roll-forward to `ff8f6a11` → healthz
   `healthy 0.3.3 ff8f6a11 native 7a57bae3…`. Vendor stayed off throughout.

### End state

- `jan`: v0.3.3 active on `:18791` (`chefgroep-commander.service`), vendor
  `desktop-commander-remote.service` stopped (config preserved; one-line
  revert: `sudo systemctl start desktop-commander-remote.service`).
- Unrelated workloads untouched: 5 `actions.runner` units still running;
  `chefgroep-commander-public` (:18794) and v033-canary (:18795) unaffected.
- No `mcp.desktopcommander.app` reference in live MCP client configs on jan
  (`.claude.json` mcpServers empty; `.codex/config.toml` holds only project
  workspace entries); earlier hits were historical audit-store traces.

## Next evidence owed

- Deeper behavioral parity beyond healthz/MCP-initialize (bounded job +
  file mutation + audit row through the canary workspace) via the supported
  collector.
- `chef-platform-aws-01` and `chefgroep-1` remain unprobed (off-tailnet /
  unreachable); fleet inventory still incomplete for non-canary devices.
- Written record that the vendor stays off on jan vs. one-line revert.
