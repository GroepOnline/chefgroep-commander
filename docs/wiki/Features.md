# Features

Commander combines a small set of execution contracts with device-local state. These pages follow user workflows across package boundaries rather than repeat package internals.

- [Execution](Execution-Lifecycle.md): device discovery, literal commands, job control, agent tasks and verified operations.
- [Snapshots and search](Feature-Snapshots-and-Search.md): bounded inspection, safe mutation and recovery.
- [Target provisioning](Feature-Target-Provisioning.md): separate sandbox compute and capacity-aware placement.
- [Transport](Feature-Transport.md): HTTP, stdio, optional ingress and the workspace widget.
- [Security](Security-and-Policy.md): identity, capability checks and bounded authority.

The implemented catalog is in `packages/gateway/src/server.mjs`. `docs/ROADMAP.md` also describes future or staged capabilities; a roadmap entry is not evidence that every transport exposes it. In particular, the gateway run schema advertises exit waiting, `machine.devices` is read-only discovery rather than selection, `target.execute` is opt-in SPACE admission rather than device execution, placement is a library seam rather than an extra MCP tool, and device keypair enrollment remains proposed.

See [architecture](System-Architecture.md) and [API](API.md).
