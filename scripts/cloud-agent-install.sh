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
# 0. Disable executable Git filters in the effective config.
#
# packages/files workspace inspection rejects filter.*.clean/process,
# including system Git LFS. Cursor's image ships LFS in /etc/gitconfig, which
# makes `npm test`, pre-commit, and machine.workspace fail on Cloud Agents.
# Clearing those system keys is host-state reconciliation, not a weakening of
# the inspector: a workspace that still defines its own filters is rejected.
# ---------------------------------------------------------------------------
disable_system_git_filters() {
  local key
  for key in filter.lfs.clean filter.lfs.smudge filter.lfs.process filter.lfs.required; do
    git config --system --unset-all "$key" >/dev/null 2>&1 || true
    if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
      sudo git config --system --unset-all "$key" >/dev/null 2>&1 || true
    fi
  done
  if git config --null --name-only --list 2>/dev/null | tr '\0' '\n' | grep -qE '^filter\..*\.(clean|process)$'; then
    echo "ERROR: effective git config still has executable clean/process filters (workspace inspect would fail)." >&2
    git config --null --name-only --list 2>/dev/null | tr '\0' '\n' | grep -E '^filter\.' >&2 || true
    return 1
  fi
  echo "git filters: no executable clean/process filters in effective config"
}

disable_system_git_filters
if [ "${1:-}" = "--git-filters-only" ]; then
  exit 0
fi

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
  # Stay on Node 22, matching the repo's CI/runtime compatibility lane. Do not
  # silently drift to a newer LTS just because Cursor updates its base image.
  while IFS= read -r candidate; do
    [ -x "$candidate" ] || continue
    if node_has_fts5 "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done < <(find "$nvm_dir/versions/node" -mindepth 3 -maxdepth 3 -type f -path '*/v22.*/bin/node' -print 2>/dev/null | sort -Vr)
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
    # shellcheck disable=SC1091
    . "$nvm_dir/nvm.sh" >/dev/null 2>&1 || true
    nvm install 22 >/dev/null 2>&1 || true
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
# 1b. Mirror the FTS5 node into a system bin dir on the sanitized subprocess
# PATH. packages/targets spawns workload-grant helpers (`#!/usr/bin/env node`)
# with a scrubbed PATH of /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:
# /sbin:/bin (packages/targets/src/grants.js). /usr/local/cargo/bin is not on
# that list, so without a node there those helpers fail with exit-127 and the
# tests/targets grant-broker suite fails. /usr/local/bin is on that PATH.
# ---------------------------------------------------------------------------
if [ -n "${fts5_node:-}" ]; then
  mirror_dir_node="$(dirname "$fts5_node")"
  mirror_into_usr_local_bin() {
    local name
    for name in node npm npx; do
      [ -e "$mirror_dir_node/$name" ] || continue
      if [ -w /usr/local/bin ]; then
        ln -sf "$mirror_dir_node/$name" "/usr/local/bin/$name"
      elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
        sudo ln -sf "$mirror_dir_node/$name" "/usr/local/bin/$name"
      fi
    done
  }
  mirror_into_usr_local_bin || true
fi
sanitized_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
sanitized_node_has_fts5() {
  env -i PATH="$sanitized_path" node -e 'const {DatabaseSync}=require("node:sqlite");new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)")' >/dev/null 2>&1
}

if ! sanitized_node_has_fts5; then
  echo "ERROR: sanitized subprocess PATH node must provide SQLite FTS5 for packages/targets grant helpers." >&2
  exit 1
fi
echo "sanitized node: $(env -i PATH="$sanitized_path" sh -c 'command -v node') $(env -i PATH="$sanitized_path" node -v) (SQLite FTS5 available)"

# ---------------------------------------------------------------------------
# 2. Install Node dependencies from the lockfile.
# ---------------------------------------------------------------------------
npm ci

# ---------------------------------------------------------------------------
# 3. Fetch Rust deps and build the native commanderd release binary so the
#    gateway's native execution path is ready on first boot.
#
#    If a branch pins a Rust toolchain (rust-toolchain.toml, e.g. the CI
#    hardening lane), materialize it up front so it is baked into the snapshot
#    and cargo does not stall on a first-use rustup download. cargo is a rustup
#    proxy, so the build below would install it lazily too; doing it explicitly
#    keeps the install log clear and pulls the pinned components (rustfmt/clippy).
# ---------------------------------------------------------------------------
if [ -f rust-toolchain.toml ] && command -v rustup >/dev/null 2>&1; then
  echo "Materializing pinned Rust toolchain from rust-toolchain.toml..."
  rustup show >/dev/null 2>&1 || true
fi
cargo fetch --locked
cargo build --release --locked -p commanderd

# Portable CE skills (ce-*/lfg) live in ~/.agents/skills, not in git.
# ChefGroep meta-skills sync is a no-op until CHEFGROEP_SKILLS_REPO is set.
chmod +x scripts/sync-ce-portable-skills.sh scripts/sync-chefgroep-skills.sh
bash scripts/sync-ce-portable-skills.sh
bash scripts/sync-chefgroep-skills.sh

# Fail the Build instead of snapshotting a subtly broken agent environment.
node scripts/cloud-agent-doctor.mjs --build

echo "ChefGroep Commander cloud-agent install complete."
