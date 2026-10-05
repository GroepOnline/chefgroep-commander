# Commander CI runners

The legacy Azure Spot repo-scoped runners (`az-spot-commander-ci`,
`az-spot-commander-ci-2`, and `az-spot-commander-artifact`) are retired.
Their GitHub runner registrations were removed on 2026-09-30. Do not recreate
those slots or route workflows to `pr-isolated`, `heavy`, or `artifact-pr`.

General Commander CI is routed through the isolated OCI ARC scale set:

```yaml
runs-on:
  group: commander-ci-ephemeral
  labels: commander-ci-oci
```

`.github/workflows/oci-arc-admission-smoke.yml` is the admission/security
smoke for that pool. It verifies an ephemeral Linux/X64 worker without Docker,
Chef host state, Kubernetes service-account credentials, or private control
plane reachability.

## Shared toolchain

`bootstrap-runner-toolchain.sh` contains only the pinned build toolchain used
by trusted release infrastructure. It has no GitHub runner registration path
and no Azure Spot slot names.

## Trusted publisher

The trusted `artifact-builder` publisher is a separate release authority and
is not part of the retired Spot CI lane. Keep pull-request jobs off it.
Provisioning remains in:

- `bootstrap-platform-publisher.sh`
- `provision-platform-publisher.sh`

The publisher consumes `bootstrap-runner-toolchain.sh` for the pinned Rust/Zig
cross-build toolchain.
