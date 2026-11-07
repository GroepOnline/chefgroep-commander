# ADR-0025: Optional local plan receipt

Status: Proposed
Date: 2026-11-07

## Context

ADR-0024 walks a request on the serverless control spine and returns a plan. Operators sometimes need a local record that a walk happened, with the same audit hash the plan already carries. That record must not become another graph node, a network hop, or a place where command text, environment, or secrets land.

## Decision

`createGraphRuntime` accepts an optional `receiptDir`. When the caller passes a directory, a completed walk appends one JSON line to `plan-receipts.jsonl` in that directory. The line has only `operation`, `device_id`, `decision`, and `audit_sha256`, copied from the plan after the closed-field walk. When no directory is passed, the runtime does not touch the filesystem and the plan shape stays as in ADR-0024.

The writer is not a catalog node, has no idle cost, and is not required to produce a plan. The walk still refuses resident handlers and does not invoke `commanderd`. Receipt I/O stays on the local filesystem.

## Consequences

- Gateway and Worker hosts that do not pass `receiptDir` keep today's behavior.
- A configured directory that cannot be appended fails the walk after the plan is computed, so a requested receipt is not silently dropped.
- Command text never becomes a receipt field because it is rejected before a plan exists and is not copied onto the line.
- The writer lives in `packages/graph/src/runtime.js`, which is already on the root `lint` list. It is not a separate module and not a catalog node.
