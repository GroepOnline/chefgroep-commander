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
VNC/noVNC endpoint, provider credential, signed URL, or browser profile in a
target result.

An injected `desktopAccessBroker` is required before lookup/create. It is the
only component allowed to issue a user view URL, and must return an HTTPS URL
without query, fragment, or userinfo plus an expiry no later than 60 minutes.
That URL is an authenticated Commander/ingress route, not a provider endpoint.
The provider result declares desktop artifacts `digest-ref-only`; raw downloads
and browser-profile export remain an explicit artifact/evidence integration.

## Consequences

- This uses Daytona's built-in computer-use facility; no synthetic display,
  custom VNC service, laptop desktop, Docker runtime, or provider provisioning
  is introduced.
- Production composition must supply the access broker, exact approved desktop
  image/browser evidence, an immutable `commanderd` artifact resolver when
  bootstrapping, and ingress authentication before a real `target.prepare`.
- The profile does not alter Commander ingress, deployment, CI runner labels,
  or Cloudflare configuration.
