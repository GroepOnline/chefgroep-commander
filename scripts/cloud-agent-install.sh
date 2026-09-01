#!/usr/bin/env bash
#
# Cloud Agent bootstrap for ChefGroep Commander.
#
# Idempotent: safe to run repeatedly and against cached/snapshot state.
# Prepares the two first-party applications used for end-to-end development:
#   - the Node Streamable-HTTP gateway (packages/gateway)
#   - the native Rust commanderd execution engine (crates/commanderd)
#
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

# ---------------------------------------------------------------------------
# 1. Ensure the default `node` on PATH has SQLite FTS5.
#
# Commander's audit store (packages/audit) and embedded search rely on the
# node:sqlite FTS5 virtual table. Cursor's bundled /exec-daemon/node is built
# without FTS5, and at agent runtime it is the first `node` on PATH, so tests
# and the gateway audit path fail with "no such module: fts5". An official Node
# build (installed via nvm) does include FTS5.
#
# /usr/local/cargo/bin is the first PATH entry and precedes /exec-daemon (and it
# is writable), so a node/npm/npx shim there becomes the default `node` for
# agents without editing the platform-managed PATH. The shim is created
# UNCONDITIONALLY (whenever an FTS5-capable build exists): during an environment
# build the install phase can already resolve to the nvm build, but a freshly
# booted agent resolves bare `node` to /exec-daemon/node, so the shim must be
# baked into the snapshot regardless of what `node` resolves to right now.
# ---------------------------------------------------------------------------
node_has_fts5() {
  "$1" -e 'const {DatabaseSync}=require("node:sqlite");new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)")' >/dev/null 2>&1
}

find_fts5_node() {
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}" candidate
  # Prefer newest nvm-managed official build that has FTS5.
  for candidate in $(ls -d "$nvm_dir"/versions/node/*/bin/node 2>/dev/null | sort -Vr); do
    [ -x "$candidate" ] || continue
    if node_has_fts5 "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

ensure_fts5_node() {
  local found
  found="$(find_fts5_node || true)"
  if [ -n "$found" ]; then echo "$found"; return 0; fi
  # Resilience against base-image drift: if no nvm-managed build has FTS5,
  # install an official Node via nvm (needs egress to nodejs.org) and re-check.
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$nvm_dir/nvm.sh" ]; then
    echo "No FTS5-capable Node found; installing one via nvm..." >&2
    # shellcheck disable=SC1090
    . "$nvm_dir/nvm.sh" >/dev/null 2>&1 || true
    { nvm install --lts >/dev/null 2>&1 || nvm install 22 >/dev/null 2>&1; } || true
  fi
  find_fts5_node || true
}

shim_dir="/usr/local/cargo/bin"
fts5_node="$(ensure_fts5_node)"
if [ -z "${fts5_node:-}" ]; then
  # Nothing to shim to. Only fatal if the current default also lacks FTS5.
  if ! node_has_fts5 "$(command -v node)"; then
    echo "ERROR: no FTS5-capable Node.js build found (needed by node:sqlite audit/search)." >&2
    exit 1
  fi
else
  node_bin_dir="$(dirname "$fts5_node")"
  if [ -w "$shim_dir" ]; then
    ln -sf "$node_bin_dir/node" "$shim_dir/node"
    ln -sf "$node_bin_dir/npm" "$shim_dir/npm"
    ln -sf "$node_bin_dir/npx" "$shim_dir/npx"
    [ -e "$node_bin_dir/corepack" ] && ln -sf "$node_bin_dir/corepack" "$shim_dir/corepack"
    hash -r || true
  elif ! node_has_fts5 "$(command -v node)"; then
    echo "ERROR: FTS5 node found at $fts5_node but shim dir $shim_dir is not writable." >&2
    exit 1
  fi
fi

if ! node_has_fts5 "$(command -v node)"; then
  echo "ERROR: default node ($(command -v node), $(node -v)) still lacks SQLite FTS5." >&2
  exit 1
fi
echo "node: $(command -v node) $(node -v) (SQLite FTS5 available)"

# ---------------------------------------------------------------------------
# 2. Install Node dev dependencies (husky/lint-staged/prettier) from the lock.
# ---------------------------------------------------------------------------
npm ci

# ---------------------------------------------------------------------------
# 3. Fetch Rust deps and build the native commanderd release binary so the
#    gateway's native execution path is ready on first boot.
# ---------------------------------------------------------------------------
cargo fetch --locked
cargo build --release --locked -p commanderd
echo "commanderd: $(./target/release/commanderd 2>&1 | head -1)"

echo "ChefGroep Commander cloud-agent install complete."
