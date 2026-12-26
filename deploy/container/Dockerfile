# Multi-platform Node index, resolved from the official registry on 2026-10-01.
# The native runtime is the verified release tarball, not a source rebuild.
FROM node:26.15.0-bookworm@sha256:b355f0cc26c413eda7a4e04be3d14a992b5aa37ee2a5d772f626f01f77c47255
WORKDIR /opt/commander
ADD --chown=node:node runtime.tar.gz ./
COPY --chown=node:node native-gateway-smoke.mjs scripts/ci/native-gateway-smoke.mjs
USER node
ENV COMMANDER_COMMANDERD_BIN=./bin/commanderd
# Loopback remains the CLI default. Operators must explicitly configure an
# authenticated remote bind, workspace mount, device identity and state root.
ENTRYPOINT ["node", "packages/gateway/src/cli.mjs"]
