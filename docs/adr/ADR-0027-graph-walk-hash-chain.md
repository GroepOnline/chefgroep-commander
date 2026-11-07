# ADR-0027: Hash-chain the serverless graph walk

Status: Proposed
Date: 2026-11-07

## Context

ADR-0025 walks a request across the serverless spine and recorded one digest on the audit step. That digest covered a walk summary. It did not show that each later step saw the earlier steps. A substituted middle step would still look locally intact. The Worker entry must keep loading without `node:crypto`.

## Decision

Each walk step carries `previous` and `digest`.

- The preimage is the previous digest, the step `id`, the step `residency`, and the closed audit fields `operation`, `device_id`, and `decision`.
- The first previous digest is 64 zero hex characters, the same genesis width as the device audit chain.
- The digest is SHA-256 from Web Crypto (`crypto.subtle`). The graph package does not import `node:crypto`.
- Serialize the six preimage fields as a JSON object with keys sorted lexicographically (`decision`, `device_id`, `id`, `operation`, `previous`, `residency`), no whitespace, and standard JSON string escaping. Encode that JSON as UTF-8, hash those bytes, and emit lowercase hexadecimal. A control walk uses JSON `null` for `device_id`; `decision` is the plan's `status`. The hash is an integrity chain, not a signature or an authorization proof.
- Command text, environment, stdin, secrets, `principal_id`, and capability lists are not preimage fields. Closed-field rejection still happens before the walk.
- `chain_head` is the last step digest. `audit_sha256` is the audit step digest, so it already depends on the steps before audit.
- The resident `commanderd` step is chained. The runtime still does not invoke it and still rejects a resident handler.
- `device_id` rules are unchanged: an effect walk echoes the caller device and fails closed on a missing or PID-only route.

## Consequences

- Replacing any earlier digest changes every later digest.
- A Worker plan's chain digest can be reproduced from its step list and the plan fields `operation`, `device_id`, and `status` (used as `decision` in the preimage). The check does not contact a device and does not fetch.
- The first step of `graph.plan` without a device has preimage `{"decision":"settled","device_id":null,"id":"ingress","operation":"graph.plan","previous":"0000000000000000000000000000000000000000000000000000000000000000","residency":"serverless"}` and digest `4caa21bfd8de2184dd826ff9dc19d5d5f42d2371d3a11d3f2a4811347ef52f50`.
- This ADR does not admit public Cloudflare ingress and does not move device execution off `commanderd`.

## Alternatives rejected

- Importing `chainHash` from `packages/protocol`, because that module uses `node:crypto` and would load it into the Worker entry.
- Hashing the whole step object, because principal ids, capability counts, and later extra fields would enter the chain.
- A single trailing digest, because a test could not show that a middle step depends on the previous step.
