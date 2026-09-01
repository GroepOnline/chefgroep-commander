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
# without FTS5, and it precedes the nvm bin dir on PATH, so tests and the
# gateway audit path fail with "no such module: fts5". An official Node build
# (installed via nvm) does include FTS5. /usr/local/cargo/bin is the first,
# writable PATH entry, so shimming node/npm/npx there makes the FTS5-capable
# build the default without editing the platform-managed PATH.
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

shim_dir="/usr/local/cargo/bin"
if ! node_has_fts5 "$(command -v node)"; then
  fts5_node="$(find_fts5_node || true)"
  if [ -z "${fts5_node:-}" ]; then
    echo "ERROR: no FTS5-capable Node.js build found (needed by node:sqlite audit/search)." >&2
    exit 1
  fi
  node_bin_dir="$(dirname "$fts5_node")"
  if [ -w "$shim_dir" ]; then
    ln -sf "$node_bin_dir/node" "$shim_dir/node"
    ln -sf "$node_bin_dir/npm" "$shim_dir/npm"
    ln -sf "$node_bin_dir/npx" "$shim_dir/npx"
    [ -e "$node_bin_dir/corepack" ] && ln -sf "$node_bin_dir/corepack" "$shim_dir/corepack"
    hash -r || true
  else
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
