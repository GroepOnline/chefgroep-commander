# ChefGroep Daytona CUA desktop - bounded, opt-in

The container is a **disposable test desktop**, not a production SPACE
executor or a Cua Driver session. It is integrated into the Commander #206
branch so a reviewer can reproduce the remote GUI acceptance without adding
a second lifecycle orchestrator. Exact current production readiness remains
owned by TargetFabric and Commander policy.

- Build: `Dockerfile` pinned to Node 22 Bookworm OCI index SHA-256, with
  Chromium, Xvfb, XFCE, x11vnc, noVNC and X11 input tools installed.
- Access: `daytona` CLI authenticates to the existing **ChefGroep** org;
  no public sandbox, VNC binds to localhost, CDP binds to 127.0.0.1.
  The fixture loads a local file. Never publish CDP or unauthenticated VNC.
- Resource caps: 2 vCPU, 4 GiB RAM, 10 GiB disk, EU, provider wall-clock
  TTL 45 minutes, auto-stop and auto-delete after 30 minutes.
  The CLI's `--memory` value is interpreted in **GB** despite its help text
  describing MB; passing `4096` correctly failed with a 4096 GB error.
- Reuse: `run.sh` verifies an existing same-name sandbox's immutable
  creation deadline and identity, never reanchors TTL and never recreates
  or relabels the existing object. Provision verifies absence across the
  paginated sandbox inventory before creating; lookup or inventory errors
  fail closed. Provision is explicit:
  `bash deploy/daytona/run.sh provision`.
- Acceptance: `bash deploy/daytona/run.sh accept` uses authenticated
  `daytona exec` to start the desktop, captures screenshots, extracts
  pixel coordinates from Chrome DevTools Protocol, issues actual X11 mouse
  click and keyboard type, and asserts the page's changed DOM/title.
  It tests the existing sandbox; no cloud endpoint or browser credentials
  enter the command stream.

## First live receipt (2026-10-17)

Sandbox `140d6b9e-7c1b-4814-bce7-6f878cf63ec6`, target `eu`,
sandboxClass `container`, `public:false`, org
`bb665eb6-91e4-4d31-8e27-e4d6199d07ea`. Provider snapshot reference
`daytona-1fb4eff8db542de39eaf968270dc9b2679cbbdf5922bacc85a88c5d7eeb3cfe9:daytona`.
`autoDestroyAt: 2026-10-17T06:06:36.865Z`.
Chromium `Chrome/155.0.8059.79`; local CDP `CUA READY` then verified
`CUA VERIFIED CHEFGROEP`; keyboard result `CHEFGROEP CUA PASS`.
Screenshot receipt SHA-256
`9726ca2559c3ff4099545fc265f4fa9228876a6985a8a9d48e30c7358c57816e`.

## Remaining admission gates

This is an SDK/CLI control-plane execution with an operator's authenticated
Daytona grant. It does **not** establish Cua Driver MCP consent/attestation or
SPACE command stream execution. Do not flip `execution_ready:false` or
`ttl_enforced:false` for SPACE. The Docker image's pinned base does not by
itself make Debian APT packages immutable; promote only an audited, pinned
snapshot identity plus verified commanderd artifact and approval chain.
The existing Daytona `browser` profile uses the provider-default snapshot;
the custom snapshot needs a separately tested opt-in profile before admission.
