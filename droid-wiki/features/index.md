# Features

Commander combines a small set of execution contracts with device-local state. These pages follow user workflows across package boundaries rather than repeat package internals.

- [Execution](execution.md): literal commands, job control, agent tasks and verified operations.
- [Snapshots and search](snapshots-search.md): bounded inspection, safe mutation and recovery.
- [Target provisioning](target-provisioning.md): separate sandbox compute and capacity-aware placement.
- [Transport](transport.md): HTTP, stdio, optional ingress and the workspace widget.
- [Security](security.md): identity, capability checks and bounded authority.

The implemented catalog is in `packages/gateway/src/server.mjs`. `docs/ROADMAP.md` also describes future or staged capabilities; a roadmap entry is not evidence that every transport exposes it. In particular, the gateway run schema advertises exit waiting, placement is a library seam rather than an extra MCP tool, and device keypair enrollment remains proposed.

See [architecture](../overview/architecture.md) and [API](../api.md).
