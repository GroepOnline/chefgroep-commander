# Computer (CUA)

## Purpose

`@chefgroep/commander-computer` holds the opt-in computer-use extension: a
capability-gated, user-attested GUI observation/input driver plus a transport
client for an approved `cua-spacesd` Streamable HTTP `/mcp` instance. ADR-0023
owns the boundary. This package provides no automatic login, session grant,
`run_script`, Teleport or blanket CUA capability.

## Driver and transport

`packages/computer/src/cua-driver.js` implements `CuaComputerExtension`: bounded
snapshots (`s<id>:<seq>` element tokens), allowlisted buttons, typed control and
policy errors (`CUA_POLICY_DENIED`, driver/timeout/ambiguous classes). Desktop
input still passes window-snapshot, caller-consent and capability checks owned
externally by the trusted operator.

`packages/computer/src/cua-spaces-mcp.js` is transport only. It requires an
explicitly configured, approved endpoint (`COMMANDER_CUA_SPACES_MCP=1`, URL plus
host allowlist, service bearer in a private non-symlinked file), speaks MCP
`2025-06-18`, verifies `serverInfo.name === 'cua-driver'` and discovers five
tools (`get_window_state`, `get_desktop_state`, `click`, `type_text`,
`verify_state`). HTTP is loopback-only; remote endpoints need HTTPS plus exact
host(:port) allowlist entries; redirects fail closed. One bound
`Mcp-Session-Id` per client; responses are size-bounded (default 64 MiB);
unsolicited server requests and replayed input are rejected.

## License boundary

`trycua/cua`'s Cua Driver is MIT, but `cua-spacesd`/Cua Spaces is FSL-1.1-MIT;
this adapter vendors no FSL/AGPL implementation. Networked/proprietary
deployment needs separate license review. See
[`docs/CUA-SPACES-TRANSPORT.md`](../CUA-SPACES-TRANSPORT.md).

## Modification

Keep attestation and capability authorization outside the transport. Extend the
approved-host and error contracts with tests; `node --test
tests/targets/cua-spaces-mcp.test.mjs` exercises mocked connections and the
attested wrapper — not a real GUI session.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/computer/src/cua-driver.js` | CUA extension policy and bounded control |
| `packages/computer/src/cua-spaces-mcp.js` | Approved spaces MCP transport client |
| `packages/computer/src/index.js` | Package entry |
| `tests/targets/cua-spaces-mcp.test.mjs` | Transport and attestation tests |

## Scope and history

3 source files; tests live in the shared targets suite. See
[measurement limits](By-the-Numbers.md) and
[SPACE admission](Feature-Target-Provisioning.md).
