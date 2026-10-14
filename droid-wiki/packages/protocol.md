# Protocol

## Purpose

The protocol package defines device-scoped identities and structured results shared by transports, jobs and evidence. JavaScript constructors and the JSON schema are more complete than the Rust type stubs.

## Key abstractions

`createRunResult` and `boundWindow` in `packages/protocol/src/envelope.js` normalize output windows, absolute byte cursors and optional content-addressed overflow references. Defaults are schema version 1, protocol `chefgroep.commander.protocol.v1` and an 8,192-byte window.

`makeAddress` in `packages/protocol/src/address.js` builds the three-part address. Numeric/PID-only routes are rejected. `createRequestIdentity` in `packages/protocol/src/request-identity.js` separates semantic retry identity from trace and audit correlation.

`createExecutionIdentityEnvelope` in `packages/protocol/src/execution-identity.js` records resolved authority without carrying credentials. A valid denial envelope is evidence, not permission to execute.

## Integration and modification

Update the constructor, `packages/protocol/schema/v1.json` and protocol tests together. Preserve the distinction between protocol schema version 1, MCP transport version 2025-06-18 and control-contract v2 concepts. The Rust declarations in `crates/protocol/src/lib.rs` are not a generated full validator.

See [data models](../reference/data-models.md) and [API](../api.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/protocol/src/envelope.js` | Result and domain constructors |
| `packages/protocol/src/address.js` | Explicit addressing |
| `packages/protocol/src/canonical.js` | Canonical JSON and hash chaining |
| `packages/protocol/schema/v1.json` | Wire schema |
| `crates/protocol/src/lib.rs` | Native protocol type stubs |

## Scope and history

8 JavaScript source files plus 1 Rust source file; 9 external protocol test files, shared across these contracts. See [measurement limits](../by-the-numbers.md).
