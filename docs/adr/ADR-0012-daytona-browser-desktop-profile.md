# ADR-0012 — Daytona browser desktop profile

Status: Accepted for bounded provider contract
Date: 2026-09-08

## Context

The exact-pinned `@daytona/sdk@0.207.0` exposes `sandbox.computerUse`. Its
documented `start()` operation starts Xvfb, Xfce, x11vnc and noVNC; the same API
provides mouse, keyboard, screenshots, accessibility and recording operations.
The Toolbox OpenAPI documents `/computeruse/start`, `/computeruse/status`, and
the input/screenshot endpoints. The start response does not provide a safe
user-facing URL or bearer token.

## Decision

The existing `browser` target profile is a bounded `2 vCPU / 4 GiB / 8 GiB`
profile with a maximum 60-minute lifetime. The Daytona provider starts and
requires all four documented computer-use processes, then runs a fixed browser
availability probe. A missing computer-use API, desktop process, or installed
browser fails provisioning and follows ordinary partial-provision cleanup.

The provider advertises desktop view/screenshot/mouse/keyboard and interactive
browser capabilities only after those checks pass. It never exposes a Daytona
VNC/noVNC endpoint, provider credential, standard preview header token, signed
preview URL, or browser profile in a target result. User view is the native,
authenticated Daytona Dashboard VNC flow; it is not a new Commander service.

The browser profile omits `image` and `snapshot`, because Daytona documents VNC
and Computer Use only for its default image. It creates a private target with a
strict provider domain allowlist and forbids secrets, workspaces, and bootstrap
artifacts. The provider result declares desktop artifacts `digest-ref-only`;
raw downloads and browser-profile export remain an explicit artifact/evidence
integration.

## Consequences

- This uses Daytona's built-in computer-use facility; no synthetic display,
  custom VNC service, laptop desktop, Docker runtime, or provider provisioning
  is introduced.
- Production composition must supply exact provider-default-image/browser
  evidence and an immutable `commanderd` artifact resolver when bootstrapping.
- The profile does not alter Commander ingress, deployment, CI runner labels,
  or Cloudflare configuration.
