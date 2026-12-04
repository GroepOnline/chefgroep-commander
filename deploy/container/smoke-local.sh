#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf '%s\n' 'Usage: bash deploy/container/smoke-local.sh ghcr.io/groeponline/chefgroep-commander@sha256:<64 lowercase hex>' \
    'Prerequisite: verify release provenance and load the image locally; this script never pulls.' \
    'Optional: COMMANDER_CONTAINER_ENGINE=docker (default) or podman.'
}

if [[ "$#" -eq 1 && "$1" == '--help' ]]; then
  usage
  exit 0
fi
if [[ "$#" -ne 1 || ! "${1:-}" =~ ^ghcr\.io/groeponline/chefgroep-commander@sha256:[0-9a-f]{64}$ ]]; then
  usage >&2
  exit 2
fi

engine="${COMMANDER_CONTAINER_ENGINE:-docker}"
case "$engine" in
  docker|podman) ;;
  *) printf '%s\n' 'COMMANDER_CONTAINER_ENGINE must be docker or podman.' >&2; exit 2 ;;
esac
if ! command -v "$engine" >/dev/null 2>&1; then
  printf 'Local container engine unavailable: %s\n' "$engine" >&2
  exit 127
fi

# Do not submit even an isolated test to a remote engine.
engine_args=()
if [[ "$engine" == docker ]]; then
  endpoint="${DOCKER_HOST:-}"
  if [[ -z "$endpoint" ]]; then
    endpoint="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
  fi
  if [[ "$endpoint" != unix:///* ]]; then
    printf '%s\n' 'Refusing a non-local Docker endpoint; use a Unix socket.' >&2
    exit 2
  fi
  unset DOCKER_CONTEXT DOCKER_HOST
  engine_args=(--host "$endpoint")
else
  unset CONTAINER_CONNECTION CONTAINER_HOST
  engine_args=(--remote=false)
fi

# No network, host mount, published port, or production credential is needed.
# The verified release image carries this test and its native binary.
exec "$engine" "${engine_args[@]}" run --rm --pull=never --network=none --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=128 \
  --user=node --workdir=/opt/commander \
  --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=64m \
  --entrypoint=node "$1" scripts/ci/native-gateway-smoke.mjs ./bin/commanderd
