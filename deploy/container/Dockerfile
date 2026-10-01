# Multi-platform Node index, resolved from the official registry on 2026-10-01.
# The native runtime is the verified release tarball, not a source rebuild.
FROM node:22.22.1-bookworm@sha256:f90672bf4c76dfc077d17be4c115b1ae7731d2e8558b457d86bca42aeb193866
WORKDIR /opt/commander
ADD --chown=node:node runtime.tar.gz ./
COPY --chown=node:node native-gateway-smoke.mjs scripts/ci/native-gateway-smoke.mjs
USER node
ENV COMMANDER_COMMANDERD_BIN=./bin/commanderd
# Loopback remains the CLI default. Operators must explicitly configure an
# authenticated remote bind, workspace mount, device identity and state root.
ENTRYPOINT ["node", "packages/gateway/src/cli.mjs"]
