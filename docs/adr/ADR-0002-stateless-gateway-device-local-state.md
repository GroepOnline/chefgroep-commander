# ADR-0002: Gateway is stateless; durable state is device-local

Status: Accepted
Date: 2026-08-23
Issue: CHE-161 / CHE-163 / CHE-167

## Context

Desktop Commander remote mode couples devices to a hosted vendor (Supabase). Session identity is easy to confuse with PID or “first available host”. Horizontal scale of a stateful MCP process is poor.

## Decision

- `commander-gateway` holds no PTY, job table, or file-mutation ledger.
- Durable execution state lives in `commanderd` on the device that owns the session.
- Canonical address: `<device_id>/<session_id>/<job_id>`.
- A session/job is bound to exactly one device for its lifetime. Reconnects resume that device. Implicit default-host routing is forbidden.
- PID is a local attribute, never a cross-device route key.
- Later transport: optional ingress adapters in front of the gateway (ADR-0007) — OpenAI Secure MCP Tunnel, Cloudflare Access/Tunnel, or direct Streamable HTTP; Tailscale/private network from gateway to device. Cloudflare and OpenAI are not the execution backend. Device daemons do not require a public inbound port and `commanderd` has no OpenAI dependency.

## Consequences

- Gateway replicas are interchangeable.
- Device loss loses that device’s in-flight sessions; the gateway must fail closed rather than migrate the session.
- Vendor hosted remote / Supabase is not part of Commander.
