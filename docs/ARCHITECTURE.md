# Architecture

## Decision

Commander is not an MCP server with extra helpers. It is a distributed execution system with MCP as one transport facade.

## Components

### 1. `commander-gateway`

Stateless control-plane service. Responsibilities:

- authenticate callers;
- resolve principal -> capabilities;
- resolve device/session route;
- enforce request-level policy;
- expose MCP/HTTP adapters;
- stream progress/results;
- never own shell/process state.

The gateway may scale horizontally. A request must carry explicit `device_id` and stable session/job identifiers; implicit default-host routing is forbidden for durable sessions.

### 2. `commanderd`

One lightweight daemon per device. Linux first, later macOS/Windows service implementations.

Responsibilities:

- PTY/session lifecycle;
- process groups and background jobs;
- stdout/stderr ring buffers and cursors;
- cwd/env overlays per session;
- filesystem reads/search/mutations;
- snapshot creation/revert;
- local capability enforcement;
- audit event persistence;
- health/metrics endpoint.

Idle mode must be cheap. No Electron/browser runtime and no document-processing stack in the daemon.

### 3. Execution primitives

`machine.run` is deterministic execution. A call may wait for exit, regex, idle or timeout and may stream progress during the call.

`machine.task` is bounded autonomous execution. It may perform multiple internal run/read/edit/test iterations and returns when an explicit completion condition is reached. It must have policy limits: maximum wall time, steps, CPU/memory budget, affected paths and allowed capabilities.

`machine.screenshot` is a narrow trusted, bearer-authenticated device capability for active-desktop capture. Wayland stays under XDG Desktop Portal authority and never falls back to X11 after denial/cancellation; X11 capture is selected only for an explicitly reported X11 session. Responses return verified PNG metadata/references plus an optional typed MCP image below a hard 8 MiB cap. Managed local files use private permissions and bounded retention. See ADR-0007.

### 4. Session model

A session is bound to exactly one device for its lifetime and contains shell/PTy state, cwd, env overlay, owner, creation time and TTL.

A job is bound to one session/device and contains process-group identity, output cursors, timeout, state and mutation references.

Canonical identity:

```text
<device_id>/<session_id>/<job_id>
```

No PID-only routing across devices.

### 5. Result envelope

Every execution result should be structured:

```json
{
  "status": "exited",
  "exit_code": 0,
  "stdout": "bounded window",
  "stderr": "",
  "stdout_cursor": 19382,
  "stderr_cursor": 0,
  "duration_ms": 1847,
  "cwd": "/srv/chef",
  "host": "az-01",
  "device_id": "...",
  "session_id": "...",
  "job_id": "...",
  "pid": 1234,
  "files_changed": [],
  "snapshot_id": "...",
  "audit_id": "..."
}
```

Large output is retained in bounded local storage/blob storage and referenced by cursor/blob id. Do not repeatedly inject unbounded terminal output into model context.

## Transport

Preferred path:

```text
external agent
  -> Cloudflare Access/Tunnel
  -> commander-gateway
  -> Tailscale/private routing
  -> commanderd
```

Internal Kater/Herdr/CI callers may use the private gateway directly. Cloudflare is edge/auth, not the execution backend. Device daemons should not require public inbound ports.

### Client transports (ADR-0006)

| Client | Transport | Notes |
| --- | --- | --- |
| ChatGPT (Developer Mode connector) | Streamable HTTP `POST /mcp` | Cloud client; **cannot** spawn stdio. Public URL is Cloudflare edge later, never vendor `mcp.desktopcommander.app`. |
| Cursor / Codex (laptop) | stdio `mcp-compat` **or** the same HTTP gateway | Stdio is local-only compatibility. |
| Kater / Herdr / CI | HTTP MCP to gateway (private) | Compact adapter; no 30 native tools. |

Every `tools/call` includes `device_id`. PID is not a cross-device route key. Gateway bootstrap bind is loopback-only.

## File mutation model

Mutations use optimistic concurrency and transactional write semantics:

1. read + content hash;
2. prepare patch;
3. verify `expected_hash` and occurrence count;
4. dry-run diff;
5. persist pre-image snapshot;
6. write temporary file;
7. fsync;
8. atomic rename;
9. fsync parent directory where supported;
10. append audit event.

Conflicting writes fail instead of silently winning.

## Search

No external ripgrep binary in the final daemon. The Rust implementation should use embedded native crates/primitives for recursive ignore-aware regex search. During bootstrap a minimal Node fallback is acceptable only as a compatibility bridge.

## Snapshot and memory integration

ChefShare is the artifact/evidence plane: content-addressed file blobs, patches, manifests, execution evidence and revert material.

Brain is the semantic plane: compact statements about what happened plus stable references to snapshots/audit IDs. Do not place raw bulk output or secrets into Brain memory.

## Kater integration

Commander should appear behind Kater as an adapter/capability family or small number of composite tools. Do not expose every daemon method as a new top-level Kater tool.