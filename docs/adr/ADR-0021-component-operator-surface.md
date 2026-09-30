# ADR-0021: Component-owned operator surface

Status: Accepted
Date: 2026-09-24
Related: ADR-0010, ADR-0015, ADR-0020

## Context

The initial operator surface renders snapshot data through one browser script and
HTML strings. Missing or failed data can look empty or healthy. Product identity,
rendering and authorization also share one gateway module.

Commander must remain usable without ChefGroep Auth, DSH or other ChefGroep
products. The operator console can require a configured identity provider without
making that provider a dependency of the execution core.

## Decision

Keep one gateway origin and the existing routes. An owned `packages/operator-web`
package supplies server-rendered page components, browser components, stylesheet
and the versioned snapshot decoder. The gateway retains OAuth, cookies, CSRF,
redaction and the read-only snapshot projection. No token enters browser state.

Use native browser ES modules and DOM components rather than adding a frontend
framework and build pipeline to this bounded surface. Components own their DOM,
events and disposal; dynamic values use text nodes, never `innerHTML`.

The browser entry point mounts one controller:

```js
const app = mountOperator(document, { fetch: window.fetch.bind(window) });
// Controller owns cancellation, refresh, partial failures and teardown.
app.dispose();
```

The snapshot endpoint remains `/app/api/snapshot`. Version 1 adds an explicit
schema version, observation timestamp and section availability to the existing
read-only fields. The decoder rejects unsupported versions, malformed records
and invalid availability. Failed sources are unavailable, not empty results.
Unknown health never becomes a successful status through boolean coercion.

One refresh reads one snapshot. Components represent loading, empty, ready,
unavailable and unauthorized states separately. Request cancellation and sequence
identity prevent an older response overwriting a newer one. Previously observed
data is not represented as fresh after a failed refresh. No automatic polling,
task execution or service mutation is introduced.

Use the ChefStatus operational visual register: warm light surfaces, graphite
dark surfaces, restrained blue interaction accents, compact evidence rows and
explicit status labels. Auth branding belongs to an optional identity-provider
configuration, not the provider-neutral default copy. No runtime design-system
imports, remote fonts, CDN assets or telemetry are added.

## Alternatives and synthesis

Two structures were compared against the grounded source review:

| Criterion | Same-origin component package | Separate web shell plus extension packages |
| --- | --- | --- |
| Existing cookie/CSP boundary | Retained unchanged | Requires additional composition rules |
| Component and source ownership | One package, one decoder boundary | Multiple packages before there are multiple consumers |
| Independent execution core | Retained | Retained if composed correctly |
| Release reproducibility | Existing package archive, no new build | Extra build and distribution contracts |
| Future DSH integration | Optional consumer of the read contract | Explicit adapter, but no current consumer |

Choose the same-origin package. Adapt the second structure's provider-neutral
configuration and ownership boundary, not its premature plugin registry.
An eventual DSH extension may consume the same read-only contract; it must not
become a session or job authority.

A React bundle was considered. This slice does not justify its additional build
and release dependency. Native components still require real lifecycle and
browser tests; avoiding a framework is not permission for a monolithic script.

The two parallel design-candidate tasks failed before producing artifacts. This
decision uses the earlier source-grounded alternatives and a primary-agent
comparison, not a claimed independent multi-model review.

## Verification

- Schema and controller regressions cover malformed data, partial failure,
  cancellation, stale responses and unauthorized state.
- Gateway tests preserve cookie/token custody, CSRF, CSP and disabled-UI behavior.
- Browser checks cover 1440px and 390px, light/dark, keyboard focus, copy failure,
  retry, reduced motion and forced colors.
- Generated agent-graph and release packaging checks include the new package.
- Live identity-provider registration and end-to-end Auth login remain separate
  deployment acceptance. Fixture login is not proof of that integration.
