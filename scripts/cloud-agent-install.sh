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
# 0. Reject executable Git filters in repository config.
#
# packages/files workspace inspection rejects filter.*.clean/process only when
# the repository itself defines them (local or worktree scope). System/global
# Git LFS filters are host configuration and must not fail cloud setup; shared
# images can make /etc/gitconfig read-only, and other repositories may rely on
# a different host configuration.
# ---------------------------------------------------------------------------
assert_safe_repository_git_filters() {
  local config_entries key
  local -a inspection_env=()
  # Match workspace-guard's gitChildEnv before the repo Node runtime is installed.
  for key in PATH HOME USER LOGNAME LANG LANGUAGE LC_ALL LC_CTYPE TZ TMPDIR SystemRoot SYSTEMROOT WINDIR COMSPEC PATHEXT TEMP TMP USERPROFILE HOMEDRIVE HOMEPATH; do
    if [[ -v "$key" ]]; then inspection_env+=("$key=${!key}"); fi
  done
  if ! config_entries="$(env -i "${inspection_env[@]}" git config --show-scope --name-only --list 2>/dev/null)"; then
    echo "ERROR: unable to read git configuration; refusing unsafe workspace inspection." >&2
    return 1
  fi
  if printf '%s\n' "$config_entries" | grep -qE '^(local|worktree)[[:space:]]+filter\..*\.(clean|process)$'; then
    echo "ERROR: repository git config has executable clean/process filters (workspace inspect would fail)." >&2
    printf '%s\n' "$config_entries" | grep -E '^(local|worktree)[[:space:]]+filter\.' >&2 || true
    return 1
  fi
  echo "git filters: no repository executable clean/process filters"
}

assert_safe_repository_git_filters
if [ "${1:-}" = "--git-filters-only" ]; then
  exit 0
fi

# ---------------------------------------------------------------------------
# 1. Ensure Commander's Node 22 lane has SQLite FTS5.
#
# Commander's audit store (packages/audit) and embedded search rely on the
# node:sqlite FTS5 virtual table. Cursor's bundled /exec-daemon/node is built
# without FTS5, and at agent runtime it is the first `node` on PATH, so tests
# and the gateway audit path fail with "no such module: fts5". An official Node
# build does include FTS5.
#
# The selected runtime is linked into a repo-scoped lane under the user's home
# directory and prepended only for this install process. Do not rewrite shared
# versioned toolchains or mirror Node into /usr/local/bin: multi-repo cloud
# images can contain other repositories that require a different Node major.
# Cursor's single-repo image is the one exception that still needs a global
# /usr/local/cargo/bin shim, because its committed start command puts that
# directory first on PATH before the doctor runs.
# ---------------------------------------------------------------------------
node_has_fts5() {
  "$1" -e 'const {DatabaseSync}=require("node:sqlite");new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)")' >/dev/null 2>&1
}

node_is_supported() {
  if [ -z "${1:-}" ] || [ ! -x "$1" ]; then
    return 1
  fi
  "$1" -e 'const [major,minor,patch]=process.versions.node.split(".").map(Number);process.exit(major===22&&(minor>22||(minor===22&&patch>=1))?0:1)' >/dev/null 2>&1 &&
    node_has_fts5 "$1"
}

find_fts5_node() {
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}" candidate current_node
  # Stay on Node 22, matching the repo's CI/runtime compatibility lane. Do not
  # silently drift to a newer LTS just because the base image does.
  while IFS= read -r candidate; do
    if node_is_supported "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done < <(find "$nvm_dir/versions/node" -mindepth 3 -maxdepth 3 -type f -path '*/v22.*/bin/node' -print 2>/dev/null | sort -Vr)
  for candidate in /opt/hostedtoolcache/node/22.*/x64/bin/node; do
    if node_is_supported "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done
  current_node="$(command -v node 2>/dev/null || true)"
  if node_is_supported "$current_node"; then
    echo "$current_node"
    return 0
  fi
  return 1
}

ensure_fts5_node() {
  local found
  found="$(find_fts5_node || true)"
  if [ -n "$found" ]; then echo "$found"; return 0; fi
  # Resilience against base-image drift: if no usable build exists, install an
  # official Node via nvm (needs egress to nodejs.org) and re-check.
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$nvm_dir/nvm.sh" ]; then
    echo "No FTS5-capable Node 22 found; installing one via nvm..." >&2
    # shellcheck disable=SC1091
    . "$nvm_dir/nvm.sh" >/dev/null 2>&1 || true
    nvm install 22 >/dev/null 2>&1 || true
  fi
  find_fts5_node || true
}

link_node_tools() {
  local target_dir="$1" name
  for name in node npm npx corepack; do
    [ -e "$node_bin_dir/$name" ] || continue
    if [ -w "$target_dir" ]; then
      ln -sf "$node_bin_dir/$name" "$target_dir/$name"
    elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
      sudo ln -sf "$node_bin_dir/$name" "$target_dir/$name"
    else
      return 1
    fi
  done
}

lane_dir="$HOME/.local/share/chefgroep-commander/node22-bin"
shim_dir="/usr/local/cargo/bin"
fts5_node="$(ensure_fts5_node)"
if [ -z "${fts5_node:-}" ]; then
  echo "ERROR: no supported Node 22.22.1+ build with SQLite FTS5 found." >&2
  exit 1
fi
resolved_node="$(readlink -f "$fts5_node" 2>/dev/null || true)"
if [ -n "$resolved_node" ] && [ -x "$resolved_node" ]; then
  fts5_node="$resolved_node"
fi

node_bin_dir="$(dirname "$fts5_node")"
if [ -L "$lane_dir" ]; then
  rm -f "$lane_dir"
fi
mkdir -p "$lane_dir"
link_node_tools "$lane_dir" || {
  echo "ERROR: could not prepare repo-scoped Node lane $lane_dir." >&2
  exit 1
}
export PATH="$lane_dir:$PATH"
hash -r || true

if [ -d /exec-daemon ] || [ "${COMMANDER_CLOUD_AGENT_GLOBAL_NODE_SHIM:-}" = 1 ]; then
  if [ ! -d "$shim_dir" ] && ! mkdir -p "$shim_dir" 2>/dev/null; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
      sudo mkdir -p "$shim_dir"
    else
      echo "ERROR: Cursor requires a writable global Node shim dir at $shim_dir." >&2
      exit 1
    fi
  fi
  link_node_tools "$shim_dir" || {
    echo "ERROR: Cursor requires a writable global Node shim dir at $shim_dir." >&2
    exit 1
  }
fi

if ! node_is_supported "$(command -v node)"; then
  echo "ERROR: default node ($(command -v node), $(node -v)) is not supported Node 22 with SQLite FTS5." >&2
  exit 1
fi
echo "node: $(command -v node) $(node -v) (SQLite FTS5 available)"

# ---------------------------------------------------------------------------
# 1b. Verify the same runtime is visible to sanitized workload-grant helpers.
# packages/targets prepends dirname(process.execPath) to the fixed system PATH
# for those helpers, so no Node mirror in /usr/local/bin is required or desired.
# ---------------------------------------------------------------------------
system_helper_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
sanitized_path="$node_bin_dir:$system_helper_path"
sanitized_node_has_fts5() {
  env -i PATH="$sanitized_path" node -e 'const {DatabaseSync}=require("node:sqlite");new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)")' >/dev/null 2>&1
}

if ! sanitized_node_has_fts5; then
  echo "ERROR: runtime-qualified helper PATH node must provide SQLite FTS5 for packages/targets grant helpers." >&2
  exit 1
fi
echo "sanitized node: $(env -i PATH="$sanitized_path" sh -c 'command -v node') $(env -i PATH="$sanitized_path" node -v) (SQLite FTS5 available)"

if [ "${1:-}" = "--node-only" ]; then
  echo "ChefGroep Commander Node lane complete: $lane_dir"
  exit 0
fi

# ---------------------------------------------------------------------------
# 1c. Ensure jq >= 1.7 via the pinned, checksum-verified CI tool installer.
# ---------------------------------------------------------------------------
jq_is_supported() {
  local jq_version
  jq_version="$(jq --version 2>/dev/null || true)"
  printf '%s\n' "$jq_version" | grep -qE '^jq-(1\.([7-9]|[0-9]{2,})|[2-9]\.|[0-9]{2,}\.)'
}

tools_bin="$HOME/.local/share/chefgroep-commander/tools-bin"
mkdir -p "$tools_bin"
export PATH="$tools_bin:$PATH"
hash -r || true

if ! jq_is_supported; then
  COMMANDER_CI_BIN_DIR="$tools_bin" bash scripts/ci/install-ci-tool.sh jq
  hash -r || true
fi

if ! jq_is_supported; then
  echo "ERROR: jq >=1.7 is required; install pinned tool via: scripts/ci/install-ci-tool.sh jq" >&2
  exit 1
fi

if [ -d /exec-daemon ] || [ "${COMMANDER_CLOUD_AGENT_GLOBAL_NODE_SHIM:-}" = 1 ]; then
  jq_source=""
  if [ -x "$tools_bin/jq" ]; then
    jq_source="$tools_bin/jq"
  else
    jq_source="$(command -v jq 2>/dev/null || true)"
  fi
  if [ -n "$jq_source" ] && [ "$jq_source" != "$shim_dir/jq" ]; then
    if [ -w "$shim_dir" ]; then
      ln -sf "$jq_source" "$shim_dir/jq"
    elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
      sudo ln -sf "$jq_source" "$shim_dir/jq"
    else
      echo "ERROR: Cursor requires a writable global shim dir at $shim_dir for jq." >&2
      exit 1
    fi
  fi
fi
echo "jq: $(command -v jq) ($(jq --version))"

# ---------------------------------------------------------------------------
# 2. Install Node dependencies from the lockfiles and wire .githooks.
# ---------------------------------------------------------------------------
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix packages/mcp-cloudflare --ignore-scripts --no-audit --no-fund
npm run prepare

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
