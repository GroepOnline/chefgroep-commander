# Multi-platform Node index, resolved from the official registry on 2026-10-01.
# The native runtime is the verified release tarball, not a source rebuild.
FROM node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be
WORKDIR /opt/commander
ADD --chown=node:node runtime.tar.gz ./
COPY --chown=node:node native-gateway-smoke.mjs scripts/ci/native-gateway-smoke.mjs
USER node
ENV COMMANDER_COMMANDERD_BIN=./bin/commanderd
# Loopback remains the CLI default. Operators must explicitly configure an
# authenticated remote bind, workspace mount, device identity and state root.
ENTRYPOINT ["node", "packages/gateway/src/cli.mjs"]
