# ADR-0018: Opt-in, privacy-bounded gateway observability

## Decision

Explicit operator configuration may enable first-party gateway Sentry and PostHog
clients. This is a narrow exception to the no-external-telemetry default, authorized
for this implementation. Donor telemetry, callbacks and hosted remote remain
blocked. Neither service is required for startup, execution or health.

Only synthetic error categories and fixed build/service tags may leave the gateway.
PostHog admits initialization only; per-tool analytics are deliberately omitted.
No commands, arguments, input/output, prompts, MCP data, paths, images, credentials,
identities or user/device/session/job/request identifiers are admissible. Raw errors,
stacks, breadcrumbs, request contexts and automatic instrumentation are disabled.
SDK event processing reconstructs outgoing events from an allowlist rather than
trying to redact arbitrary sensitive strings. No replay, autocapture, feature flags,
profiles, logs or automatic exception handlers are installed.

## Configuration

Optional environment variable names: `SENTRY_DSN`, `SENTRY_ENVIRONMENT`,
`SENTRY_RELEASE`, `POSTHOG_API_KEY`, `POSTHOG_HOST`.
PostHog defaults to the ChefGroep collector. Endpoints require HTTPS without userinfo
(except Sentry's public DSN key). Environment is restricted to fixed deployment
categories; release overrides must equal the shipped package version. Arbitrary
operator strings are never event metadata. Credentials are used only by the SDK
transport, never copied into event properties or execution environments.

## Availability and validation

SDK setup runs at listen, after the gateway is available. Failures are swallowed.
Close is bounded and idempotent. Tests use injected SDKs/transports, never live
collectors. Donor scanning continues unchanged, with a file-specific first-party
policy exception and regression tests.
