#!/usr/bin/env bash
#
# Cloud Agent commander-gateway launcher.
#
# Kept out of .cursor/environment.json so Cursor cannot pre-expand an empty
# COMMANDER_MCP_TOKEN into `if [ -n ]; then` (which is true in bash) and then
# write a zero-byte bearer file that the gateway rejects as AUTH_CONFIG_ERROR.
#
set -euo pipefail

export PATH="/usr/local/cargo/bin:${PATH}"
mkdir -p "${HOME}/.commander/jobs"

if token="$(printenv COMMANDER_MCP_TOKEN 2>/dev/null)"; then
  if [ "${#token}" -lt 24 ] || [[ "${token}" =~ [[:space:]] ]]; then
    echo "ERROR: COMMANDER_MCP_TOKEN is set but invalid; expected at least 24 characters with no whitespace." >&2
    rm -f "${HOME}/.commander/gateway.token"
    unset COMMANDER_BEARER_TOKEN_FILE
    exit 1
  fi
  ( umask 177; printf %s "${token}" > "${HOME}/.commander/gateway.token" )
  export COMMANDER_BEARER_TOKEN_FILE="${HOME}/.commander/gateway.token"
else
  unset COMMANDER_BEARER_TOKEN_FILE
  rm -f "${HOME}/.commander/gateway.token"
fi

COMMANDER_DEVICE_ID="dev-cloud-$(hostname)"
export COMMANDER_DEVICE_ID
export COMMANDER_HOST=127.0.0.1
export COMMANDER_PORT=18791
export COMMANDER_JOBS_DIR="${HOME}/.commander/jobs"
export COMMANDER_COMMANDERD_BIN="${PWD}/target/release/commanderd"
# This dev-box gateway intentionally runs host-level agent execution; declare
# the trusted class so machine.run keeps working until commanderd enforces
# sandboxed isolation.
export COMMANDER_EXEC_POLICY_CLASS=trusted

exec node packages/gateway/src/cli.mjs
