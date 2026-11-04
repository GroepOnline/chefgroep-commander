#!/usr/bin/env bash
# Shared production-dependency install for release artifacts.
# The cache key binds manifests and tool versions, not cached-file integrity.
# Reuse trusts local build-user state and is not provenance evidence.
# Authoritative artifact/determinism builds must set COMMANDER_RUNTIME_DEPS_CACHE=0
# so independent npm ci installs cannot agree merely by copying poisoned bytes.

commander_kill_descendants() {
  local pid="$1"
  local skip="${2:-}"
  local child
  local children=()
  while read -r child; do
    child="${child//[[:space:]]/}"
    [[ -n "$child" && "$child" != "$skip" ]] || continue
    children+=("$child")
  done < <(ps -o pid= --ppid "$pid" 2>/dev/null || true)
  for child in "${children[@]}"; do
    commander_kill_descendants "$child" "$skip"
    kill -TERM "$child" 2>/dev/null || true
  done
}

commander_stop_parent_watcher() {
  if [[ -z "${COMMANDER_PARENT_WATCHER:-}" ]]; then
    return 0
  fi
  kill -TERM "$COMMANDER_PARENT_WATCHER" 2>/dev/null || true
  wait "$COMMANDER_PARENT_WATCHER" 2>/dev/null || true
  COMMANDER_PARENT_WATCHER=
}

commander_on_cancel() {
  trap - TERM INT
  commander_stop_parent_watcher
  commander_kill_descendants "$$"
  exit 143
}

# If the caller (the Node test process) dies, kill this build and its children
# instead of leaving npm/cp/bash reparented and still running.
commander_adopt_parent_lifetime() {
  local parent="$PPID"
  local self="$$"
  commander_stop_parent_watcher
  (
    while kill -0 "$parent" 2>/dev/null; do
      sleep 0.5
    done
    commander_kill_descendants "$self" "$BASHPID"
    kill -TERM "$self" 2>/dev/null || true
  ) &
  COMMANDER_PARENT_WATCHER=$!
  trap 'commander_on_cancel' TERM INT
}

commander_npm_ci() {
  local prefix="$1"
  local userconfig status
  userconfig="$(mktemp)"
  # npm 11 rejects a CLI/env allow-scripts policy for project installs. A
  # developer ~/.npmrc must not change or fail the artifact graph.
  set +e
  env -u npm_config_allow_scripts -u NPM_CONFIG_ALLOW_SCRIPTS \
    npm ci --prefix "$prefix" --omit=dev --ignore-scripts --bin-links=false --no-audit --no-fund --userconfig "$userconfig"
  status=$?
  set -e
  rm -f "$userconfig"
  return "$status"
}

commander_install_production_deps() {
  local prefix="${1:?usage: commander_install_production_deps PREFIX}"
  [[ -f "$prefix/package.json" && -f "$prefix/package-lock.json" ]] || {
    echo "production install requires package.json and package-lock.json in $prefix" >&2
    return 2
  }
  if [[ "${COMMANDER_RUNTIME_DEPS_CACHE:-}" == "0" ]]; then
    commander_npm_ci "$prefix"
    return 0
  fi

  local cache_root identity key dest lock_file tmp fd
  if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
    # Never let an untrusted PR reuse or populate the developer/runner HOME
    # cache for another workflow job. RUNNER_TEMP is cleaned per Actions job.
    if [[ -n "${COMMANDER_RUNTIME_DEPS_CACHE:-}" ]]; then
      echo 'CI requires a job-scoped cache; explicit override is forbidden' >&2
      return 2
    fi
    if [[ -z "${RUNNER_TEMP:-}" || "$RUNNER_TEMP" != /* || ! -d "$RUNNER_TEMP" || -L "$RUNNER_TEMP" ]]; then
      echo 'CI requires an existing, absolute RUNNER_TEMP directory' >&2
      return 2
    fi
    cache_root="$RUNNER_TEMP/commander-runtime-deps"
  elif [[ -n "${COMMANDER_RUNTIME_DEPS_CACHE:-}" ]]; then
    cache_root="$COMMANDER_RUNTIME_DEPS_CACHE"
  else
    cache_root="${XDG_CACHE_HOME:-$HOME/.cache}/chefgroep-commander/runtime-deps"
  fi
  if [[ -L "$cache_root" ]]; then
    echo "refusing symlinked runtime dependency cache: $cache_root" >&2
    return 2
  fi
  (umask 077; mkdir -p -- "$cache_root")
  identity="$(
    cd "$prefix" || exit 2
    sha256sum package.json package-lock.json
    if [[ -d patched-deps ]]; then
      find patched-deps -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum
    fi
    node -p 'process.version + " " + process.platform + " " + process.arch'
    npm -v
    printf '%s\n' '--omit=dev --ignore-scripts --bin-links=false --no-audit --no-fund --userconfig=empty'
  )"
  key="$(printf '%s' "$identity" | sha256sum | awk '{print $1}')"
  dest="$cache_root/$key"
  lock_file="$cache_root/$key.lock"
  exec {fd}>"$lock_file"
  flock "$fd"
  if [[ ! -f "$dest/READY" || ! -d "$dest/node_modules" ]]; then
    tmp="$(mktemp -d "$cache_root/.partial.XXXXXX")"
    cp -a "$prefix/package.json" "$prefix/package-lock.json" "$tmp/"
    # file: dependencies (security-patched vendored tarballs) must resolve inside the isolated install dir.
    if [[ -d "$prefix/patched-deps" ]]; then
      cp -a "$prefix/patched-deps" "$tmp/patched-deps"
    fi
    if ! commander_npm_ci "$tmp"; then
      rm -rf "$tmp"
      flock -u "$fd"
      exec {fd}>&-
      return 1
    fi
    rm -rf "$dest"
    mkdir -p "$dest"
    mv "$tmp/node_modules" "$dest/node_modules"
    rm -rf "$tmp"
    : >"$dest/READY"
  fi
  flock -u "$fd"
  exec {fd}>&-
  rm -rf "$prefix/node_modules"
  cp -a "$dest/node_modules" "$prefix/node_modules"
}
