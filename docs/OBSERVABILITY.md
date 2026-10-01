# Observability

Commander gateway diagnostics are opt-in and fail-open with respect to serving: telemetry failures never grant access, block requests, or change execution policy.

## Runtime diagnostics

- Sentry is enabled only when `SENTRY_DSN` is configured with a valid HTTPS DSN.
- PostHog CLI analytics are enabled only when `POSTHOG_API_KEY` is configured. `POSTHOG_HOST` defaults to `https://k.chefgroep.online`.
- No session IDs, device IDs, file paths, command arguments, error messages, stack traces, request bodies, stdout, stderr, prompts, tokens, or OAuth material are exported.
- CLI analytics are aggregate-only: fixed command name, argument count, duration, exit code/success, OS, Node version, and coarse error class.
- Final Sentry and PostHog transport boundaries rebuild outgoing events from allowlisted fields and drop SDK enrichment.
- Shutdown is bounded and telemetry is flushed on normal gateway shutdown and startup failure.

The implementation and executable privacy contract live in `packages/gateway/src/observability.mjs` and `tests/gateway/observability.test.mjs`.

## Automated triage

This repository does not schedule placeholder Sentry/PostHog cron workflows. Automated issue creation or behavior analysis must only be added when executable implementation, least-privilege credentials, pinned Actions, tests, and operational ownership exist in the same change.
