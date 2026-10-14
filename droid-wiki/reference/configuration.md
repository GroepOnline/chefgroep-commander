# Configuration

The source gateway reads configuration in `packages/gateway/src/cli.mjs`; runtime packages add their own narrowly scoped options. Configure secrets through protected files or service-side secret sources, never caller tool arguments.

## Gateway and runtime

| Setting | Meaning/default |
| --- | --- |
| COMMANDER_DEVICE_ID | Explicit device identity, otherwise local identity helper. |
| COMMANDER_CWD | Gateway cwd, defaults to process cwd. |
| COMMANDER_HOST | Default **127.0.0.1**; non-loopback binds are rejected. |
| COMMANDER_PORT | CLI default 18791; valid range 1–65535. The programmatic server can use port 0 for tests. |
| COMMANDER_ALLOWED_DIRS | Platform-delimiter-separated paths; CLI defaults to cwd, not the home directory. |
| COMMANDER_JOBS_DIR | Persistence root; no configured value means no durable CLI state root. |
| COMMANDER_COMMANDERD_BIN | Verified native executable path selected in `packages/gateway/src/server.mjs`. |
| COMMANDER_BEARER_TOKEN_FILE | Incoming static bearer credential file. |
| COMMANDER_ROUTE_BEARER_TOKEN_FILE | Separate outgoing route credential file. |
| COMMANDER_DEVICE_ROUTES | JSON device-to-base-URL mapping, HTTPS except loopback HTTP. |
| COMMANDER_DEVICE_INVENTORY_FILE / COMMANDER_DEVICE_INVENTORY | Mutually exclusive file/inline registry configuration. |
| COMMANDER_MCP_URL | Existing HTTP MCP endpoint used by the stdio facade. |

`packages/jobs/src/env.js` only copies PATH, HOME, USER, LOGNAME, SHELL, TMPDIR, TERM, LANG, LC_ALL, LC_CTYPE and TZ by default. Explicit overlays still need policy sealing and secret grants.

## Optional surfaces

| Setting | Contract |
| --- | --- |
| COMMANDER_APP_UI | Enables authenticated workspace widget/inspect tool. |
| COMMANDER_APP_DOMAIN | Optional HTTPS origin without path or credentials. |
| COMMANDER_SCREEN_CAPTURE | Enables authenticated trusted screen capture. |
| COMMANDER_SCREEN_DIR | Device-local private output directory. |
| COMMANDER_SCREEN_RETENTION_MS | Default 900000; range 60000–86400000. |
| COMMANDER_SCREEN_PER_MINUTE | Default 12; range 1–600. CLI live capture budgets are 32 files/256 MiB. |
| COMMANDER_DAYTONA_TARGETS | Exact value 1 enables the provider composition. |
| COMMANDER_DAYTONA_APPROVED_API_HOSTS | Additional approved API hostnames; default provider destination is app.daytona.io over HTTPS. |
| COMMANDER_GITHUB_ALLOWED_OWNERS / COMMANDER_GITHUB_ALLOWED_HOSTS | Injected GitHub repository policy; no owner configuration means no repository policy. |
| COMMANDER_GITHUB_GRANT_HELPER | Explicit helper command for service-side grants. |
| COMMANDER_GITHUB_GRANT_HELPER_ENV_KEYS | Named allowlist for that helper's environment. |
| COMMANDER_GITHUB_GRANT_TTL_SECONDS | CLI grant default 600 seconds; broker validation enforces its limits. |

Daytona credentials remain service-side. `packages/targets/src/runtime.js` rejects telemetry-enabling environment flags before SDK loading. Optional tunnel configuration is loaded through `packages/ingress/src/registry.mjs`; do not put raw adapter keys in its public metadata.

## OAuth and diagnostics

OAuth configuration is all-or-nothing: COMMANDER_OAUTH_RESOURCE, COMMANDER_OAUTH_AUTHORIZATION_SERVER, COMMANDER_OAUTH_INTROSPECTION_URL, COMMANDER_OAUTH_SERVICE_TOKEN_FILE and COMMANDER_OAUTH_PLANE. URLs must satisfy HTTPS validation. `packages/gateway/src/oauth.mjs` supplies read/execute scope checks.

Optional SENTRY_DSN and POSTHOG_API_KEY enable bounded diagnostics; POSTHOG_HOST defaults to the first-party collector. SENTRY_ENVIRONMENT is restricted to fixed categories, and SENTRY_RELEASE overrides must equal the manifest version. See `packages/gateway/src/observability.mjs`.

COMMANDER_LINUX_SANDBOX does not create a kernel sandbox in the current JavaScript helper. Avoid exporting gateway-only COMMANDER variables into general test shells; fixture tests inherit ambient environment.

See [getting started](../overview/getting-started.md), [security](../security.md) and [monitoring](../how-to-monitor.md).
