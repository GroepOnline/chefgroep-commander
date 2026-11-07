# ADR-0024: Native commanderd host form; no bus or graph in core

Status: Accepted
Date: 2026-11-07
Related: ADR-0001, ADR-0002, ADR-0003, ADR-0010

## Context

A proposed local daemon subscribed to an unauthenticated NATS subject, executed the payload with `sh -c`, stored permissions in Memgraph or SurrealDB through `neo4rs`, and registered itself by publishing a host IP from `sysinfo`. The same proposal shipped a `FROM scratch` image with the host Docker socket or the host root mounted in, and a systemd unit with `User=root`. It closed by offering a Docker Compose of Memgraph, NATS and that process.

`commanderd` already spawns with `std::process`, process groups and a device-local ledger. `SpawnRequest` carries `cwd` and an explicit env map. When `executable` is set, that program runs with `args`. When it is absent, the local `command` string is passed to `/bin/sh -c`. That shell path is the device-local request, not an unauthenticated bus payload. Dependencies are the protocol crate plus `serde`, `serde_json`, `regex`, `sha2`, `libc` and `getrandom`. The binary does not link an async runtime, a broker client or a graph database. The gateway holds no job table (ADR-0002). Authorization is identity, capabilities and isolation (ADR-0003). Core boots without a ChefGroep product and without a required external data service (ADR-0010).

## Decision

The host form of device execution is the native `commanderd` binary, supervised by systemd as its own service user. `User=root` is rejected. The unit does not listen on a public interface. No unit file is added by this decision; phase 5 still owns the service-user, cgroup, namespace, seccomp and Landlock work.

NATS, any other message broker, Memgraph, SurrealDB and `neo4rs` are not core, not a provider and not an ingress adapter. A permissions check is not a Cypher query. A graph of IP addresses and machine ids is not a route. Routes stay `device_id/session_id/job_id`.

A later bus, if one is adopted, is egress-only from the device. It may wake a daemon. The payload is a signed protocol message naming the device, session, job and capability lease. It is never a shell string. `commanderd` does not open the bus and remains the only writer of the ledger, snapshots and audit. While the bus is down, a job that is already local keeps running. When the daemon dies, that job is `lost` and is not resumed on another host. Single-device mode works with the bus absent. Requiring a broker or a graph database at boot amends ADR-0002 and ADR-0010 and needs its own accepted ADR before any crate is added.

`FROM scratch` plus a mount of `docker.sock` or `/` is rejected. That image has no host process tree to supervise, and those mounts hand the container the host. Host execution belongs in the systemd unit.

Do not add `tokio`, `async-nats`, `neo4rs` or `sysinfo` to `commanderd` for this shape. The device workload is bounded jobs, not a packet fan-out. The security gain is the phase 5 isolation (cgroups, namespaces, seccomp, Landlock), not a smaller image.

## Consequences

- No Compose file, no new crate and no daemon code change follows from this ADR.
- `process.exec:sandboxed` stays denied until an OS isolation backend enforces it (ADR-0003). A bus ack is not that backend.
- Valkey remains the lighter optional coordination cache if a later ring only copies presence, leases and progress. NATS JetStream is the fairer bus if the requirement is ack and replay. Neither is adopted here, and neither moves into `commanderd`.
- Implicit discovery stays forbidden. A stored remote view of a job must carry the ledger generation it observed; a bare phase string copied off a bus is not authority.
