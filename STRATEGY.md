---
name: ChefGroep Commander
last_updated: 2026-08-29
---

# ChefGroep Commander Strategy

## Target problem

Agents need one private way to run commands, files, and desktops on ChefGroep machines. Vendor Desktop Commander still owns production, so first-party code that is “merged” is not the same as vendor-off.

## Our approach

Ship a first-party substrate (`commander-gateway` + `commanderd`) with MCP as a facade. Keep the vendor install as rollback until CHE-199 proves a vendor-off canary. M4 cutover before M5 fabric.

## Who it's for

**Primary:** Joep and ChefGroep agents - They're hiring Commander to run bounded machine work on fleet devices without vendor telemetry, public daemon ports, or regex-as-sandbox.

## Key metrics

- **Vendor-off canary** - CHE-199 green with vendor stopped on one canary; measured in Linear + canary evidence, not a merged PR
- **Exact-head latch** - required `merge-gate` SUCCESS and independent APPROVE on the same PR-head OID
- **Unexpected egress** - zero extra destinations in `tests/egress`; Commander telemetry stays off
- **M4-critical open PRs** - count of open PRs on the native-search / health / artifacts path; target empty after this landing round

## Tracks

### M4 vendor-off

Native durability, immutable artifacts, vendor-off canary, then staged fleet. This is the only track that may retire vendor DC.

_Why it serves the approach:_ Merged Node adapters are not production replacement.

### First-party runtime

Stateless gateway, device-scoped sessions/jobs, protocol envelopes, capability isolation, private Tailscale routing.

_Why it serves the approach:_ Agents get one interface while execution state stays on the device.

### Operator overlay

Compound Engineering overlay, skills, and `/principle` in ChefGroep voice. CLI-portable. No grok-cli farm.

_Why it serves the approach:_ Agents ship M4 without Spiral defaults or Cursor-only farms leaking into Pi.

## Not working on

- Auto-merging upstream Desktop Commander
- Fleet vendor-off from a feature PR
- grok-cli / `harness: grok` as “use Grok”
- Daytona sandbox fabric (CHE-190 / M5) until the M4 stack is on `main`
- Treating `blockedCommands` as a security boundary
