# Operator web

## Purpose

`@chefgroep/commander-operator-web` is the read-only operator surface: connect
pages, a dashboard and the feature-detected `commander_operator_snapshot`
WebMCP tool. ADR-0020 (connect UI/operator dashboard), ADR-0021 (component-owned
surface) and ADR-0024 (registered browser sessions) own the boundary. It is
presentation only — no second execution engine.

## Surface

`packages/operator-web/src/app.mjs` registers `commander_operator_snapshot`, a
read-only browser WebMCP snapshot tool that reuses the authenticated operator
UI and rejects stale or unauthorized observations. `pages.mjs` and
`components.mjs` render the operator/connect pages; `snapshot.mjs` produces the
bounded observation payload; `operator.css` carries the surface styling.

Registered browser identity and renewable operator sessions are configured on
the gateway (`COMMANDER_WEB_ACCOUNT_URL`, `COMMANDER_WEB_CLIENT_ID`,
`COMMANDER_WEB_CONNECTIONS_URL`, `COMMANDER_IDENTITY_PROVIDER_LABEL`). Same-origin
logout is preserved with strict CSRF/origin validation; cross-origin logout
with a stolen token is rejected and the session survives.

## Modification

Keep the surface read-only and authenticated; any mutating control belongs in
the governed machine catalog with its own ADR. Test origin/CSRF negatives and
session renewal together.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/operator-web/src/app.mjs` | Surface composition and snapshot tool |
| `packages/operator-web/src/pages.mjs` | Operator/connect pages |
| `packages/operator-web/src/components.mjs` | Shared components |
| `packages/operator-web/src/snapshot.mjs` | Bounded snapshot payload |

## Scope and history

4 source files plus stylesheet. See [measurement limits](By-the-Numbers.md) and
[transport](Feature-Transport.md).
