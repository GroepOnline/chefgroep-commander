---
name: ChefGroep Commander
last_updated: 2026-10-14
---

# ChefGroep Commander Strategy

## Target problem

Agents need one private way to run commands, files, and desktops on ChefGroep machines. Vendor Desktop Commander still owns production, so first-party code that is “merged” is not the same as vendor-off.

## Our approach

Ship a first-party substrate (`commander-gateway` + `commanderd`) with MCP as a facade. Keep the vendor install as rollback until CHE-199 proves a vendor-off canary. M4 cutover before M5 fabric.

**Status 2026-10-14:** source is v0.3.0 on `main`; the first-party foundation is substantially converged. Publication repairs #185 and #186 are merged. Exact-main CI, immutable artifact publication and provenance verification remain separate release gates tracked in #190. Publication and its evidence probe are the current critical path before the release-bound canary.

## Who it's for

**Primary:** Joep and ChefGroep agents - They're hiring Commander to run bounded machine work on fleet devices without vendor telemetry, public daemon ports, or regex-as-sandbox.

## Key metrics

- **Vendor-off canary** - CHE-199 green with vendor stopped on one canary, against an exact immutable release; measured in Linear + canary evidence, not a merged PR
- **Release publication health** - nightly non-publishing publication probe green on `main` for 7 consecutive days (#190)
- **Exact-head latch** - required `merge-gate` SUCCESS and substantive code/security review of the same PR-head OID; a separate GitHub APPROVE is required only when actual repository protection enforces it
- **Unexpected egress** - zero extra destinations in `tests/egress`; Commander telemetry stays off
- **M4-critical open PRs** - count of open PRs on the release / canary path; target empty after source convergence, with runtime acceptance tracked separately
- **PR-CI isolation** - untrusted PR code runs only on disposable runners without sudo, docker socket or publisher secrets (#192)

## Tracks

### M4 vendor-off

Native durability, immutable artifacts, vendor-off canary, then staged fleet. This is the only track that may retire vendor DC.

_Why it serves the approach:_ Merged Node adapters are not production replacement.

### First-party runtime

Stateless gateway, device-scoped sessions/jobs, protocol envelopes, capability isolation, private Tailscale routing.

_Why it serves the approach:_ Agents get one interface while execution state stays on the device.

### Remote front door

One first-party remote MCP entry for Claude, ChatGPT and other clients, with gateway-owned OAuth and an optional Cloudflare ingress adapter under ADR-0007. ChatGPT App surface per #55 uses that same gateway contract (#191); human connector acceptance remains to be proved.

_Why it serves the approach:_ Vendor remote stays unnecessary only when clients have a first-party way in.

### CI trust

Disposable PR hosts, separate artifact lane, shielded release publisher, legacy runners retired (#192, follow-up to #108 and #136).

_Why it serves the approach:_ Exact-head evidence is only worth trusting when the runner that produced it is.

### Operator overlay

Compound Engineering overlay, skills, and `/principle` in ChefGroep voice. CLI-portable. No grok-cli farm.

_Why it serves the approach:_ Agents ship M4 without Spiral defaults or Cursor-only farms leaking into Pi.

## Not working on

- Auto-merging upstream Desktop Commander
- Fleet vendor-off from a feature PR
- grok-cli / `harness: grok` as “use Grok”
- Daytona sandbox fabric (CHE-190 / M5) until the vendor-off canary is proven
- Treating `blockedCommands` as a security boundary
