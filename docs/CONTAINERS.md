# Commander containers: choose the right lane

| Lane | Purpose | What a pass does not establish |
| --- | --- | --- |
| [Development workspace](WORKSPACE.md#dev-container) | Edit source and run selected tests in a supported Dev Containers/Codespaces host. | Published bytes, access to a device, live client OAuth. |
| [Verified OCI runtime](RELEASE.md#what-the-release-contains) | Run the verified release image and native `commanderd` by digest. | Installed fleet state, acceptance from real ChatGPT or permission to deploy. |
| Isolated local smoke (below) | Run the existing native gateway test in a disposable, offline container, for developers or agents. | Security assurance beyond this fixture; multi-instance, network, credentials, tool access from this assistant, or vendor retirement. |
| [Managed gateway reference](GCLOUD-CLOUD-RUN.md) | Separately authorized, authenticated Cloud Run pilot. | Durable workspace/jobs or session routing between replicas. |
| [Daytona target definition](../deploy/daytona/) | Optional disposable desktop fixture, separately approved and budgeted. | A Commander gateway or access to a real fleet desktop. |

The frozen [upstream donor](../vendor/upstream-desktop-commander/) is not an image source for the first-party runtime. The CI builder and [trusted publisher](../deploy/ci-runners/README.md#trusted-publisher) are separate roles. Do not place publisher credentials or the publisher's Docker socket in a developer or assistant sandbox.

## Before a runtime smoke

1. Select an authorized, disposable Linux test host with local Docker or Podman, no production secrets and no mounted host workspaces. Determine whether the host runs amd64 or arm64.
2. From [the release](https://github.com/GroepOnline/chefgroep-commander/releases) and its verified provenance, match the source commit, image subject and digest. Inspect the registry index to confirm that the intended platform exists; never substitute a moving tag. If the particular release is missing or lacks evidence, record `blocked` rather than selecting a different image without saying so.
3. An authorized operator can pull the verified digest in a separate step, or supply the same verified image through their normal artifact import. Do not send token values to an assistant. The smoke itself will not pull an image and must use a local engine. If the tool session has no local engine or verified image, record the missing prerequisite and run only the checks it can actually perform.

Set `IMAGE` to the verified, locally available reference. It must be in the form `ghcr.io/groeponline/chefgroep-commander@sha256:<digest>`.

```bash
bash deploy/container/smoke-local.sh "$IMAGE"
# On a local Podman host:
COMMANDER_CONTAINER_ENGINE=podman bash deploy/container/smoke-local.sh "$IMAGE"
```

The wrapper starts the test with no external network, no published ports, no host mounts, private temporary state, a read-only root filesystem, dropped Linux capabilities and a non-root user. The fixture starts a loopback gateway, checks the native health response and read-only inventory, rejects the forbidden raw-shell form, and checks one fixed, harmless native process. It has no production device or client setup. The container is removed on exit. Do not weaken these flags to make the smoke pass.

A successful run prints a JSON receipt with `commander.ci.native_gateway_smoke` and `result: pass`. Attach the verified image digest, source SHA, platform, engine/version, UTC time and the sanitized receipt. Record whether the image was emulated. A syntax or stub-engine test verifies only the wrapper and cannot replace a real container run.

## Build, publish and deploy are different

- `deploy/container/Dockerfile` is part of the trusted release pipeline. Its build context is a **verified** architecture-specific runtime tarball plus the baked smoke script, not the repository root. Do not use `docker build .` as a replacement for the publisher.
- To rebuild or publish a release, follow [Release](RELEASE.md), including exact source binding, architecture matrix, host capacity and attestations. This smoke neither tags nor publishes anything.
- To serve HTTPS or enroll a device, use [Operations](COMMANDER-OPERATIONS.md). Do not expose the local smoke or `commanderd`, publish a host port, reuse a production identity, or attach an assistant directly to the host daemon as a workaround.

References: [Docker run](https://docs.docker.com/reference/cli/docker/container/run/), [Podman run](https://docs.podman.io/en/latest/markdown/podman-run.1.html), [multi-platform images](https://docs.docker.com/build/building/multi-platform/).
