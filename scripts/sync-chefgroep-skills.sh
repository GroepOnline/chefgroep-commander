#!/usr/bin/env bash
# Bootstrap ChefGroep meta-skills into this Cloud/desktop agent workspace.
#
# Does not hardcode an org GitHub slug. Pass the private meta-repo via:
#   CHEFGROEP_SKILLS_REPO=github.com/<org>/chefgroep-skills
# or a full git URL in CHEFGROEP_SKILLS_GIT_URL.
#
# Installs under .cursor/plugins/chefgroep-skills/ (gitignored) so workspace
# plugin discovery can load them without committing mesh skill bodies.
#
# Usage:
#   CHEFGROEP_SKILLS_REPO=github.com/example/chefgroep-skills ./scripts/sync-chefgroep-skills.sh
#   ./scripts/sync-chefgroep-skills.sh --dry-run
#   ./scripts/sync-chefgroep-skills.sh --check
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_DIR}"

DRY_RUN=0
CHECK_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --check) CHECK_ONLY=1; shift ;;
    -h|--help)
      sed -n '2,18p' "$0"
      exit 0
      ;;
    *)
      printf '[sync-chefgroep-skills] ERROR: unknown arg %s\n' "$1" >&2
      exit 2
      ;;
  esac
done

log() { printf '[sync-chefgroep-skills] %s\n' "$*"; }

git_quiet() {
  (
    unset GIT_TRACE GIT_TRACE2 GIT_TRACE2_EVENT GIT_TRACE_CURL GIT_CURL_VERBOSE
    export GIT_TERMINAL_PROMPT=0
    exec git "$@" >/dev/null 2>&1
  )
}

PLUGIN_NAME="chefgroep-skills"
PLUGIN_DEST="${REPO_DIR}/.cursor/plugins/${PLUGIN_NAME}"
CACHE_ROOT="${CURSOR_PLUGINS_HOME:-${HOME}/.cursor/plugins}/sources/${PLUGIN_NAME}"

resolve_git_url() {
  if [[ -n "${CHEFGROEP_SKILLS_GIT_URL:-}" ]]; then
    printf '%s\n' "${CHEFGROEP_SKILLS_GIT_URL}"
    return
  fi
  if [[ -n "${CHEFGROEP_SKILLS_REPO:-}" ]]; then
    local repo="${CHEFGROEP_SKILLS_REPO}"
    repo="${repo#https://}"
    repo="${repo#git@}"
    repo="${repo%.git}"
    repo="${repo#github.com/}"
    repo="${repo#github.com:}"
    printf 'https://github.com/%s.git\n' "${repo}"
    return
  fi
  return 1
}

if [[ "${CHECK_ONLY}" -eq 1 ]]; then
  if resolve_git_url >/dev/null; then
    log "check OK (repo env present)"
    exit 0
  fi
  log "ERROR: set CHEFGROEP_SKILLS_REPO or CHEFGROEP_SKILLS_GIT_URL"
  exit 1
fi

if ! GIT_URL="$(resolve_git_url)"; then
  log "skip: set CHEFGROEP_SKILLS_REPO or CHEFGROEP_SKILLS_GIT_URL (ChefGroep meta-skills not synced)"
  exit 0
fi

if [[ "${DRY_RUN}" -eq 1 ]]; then
  log "would sync ChefGroep skills -> ${CACHE_ROOT}"
  log "would install plugin tree -> ${PLUGIN_DEST}"
  exit 0
fi

credential_free_url() {
  local url="$1"
  case "$url" in
    https://*@*) printf 'https://%s\n' "${url#https://*@}" ;;
    http://*@*) printf 'http://%s\n' "${url#http://*@}" ;;
    *) printf '%s\n' "$url" ;;
  esac
}

userinfo_basic() {
  local url="$1"
  local rest userinfo
  case "$url" in
    https://*@*|http://*@*)
      rest="${url#*://}"
      userinfo="${rest%%@*}"
      if [[ -n "${userinfo}" && "${userinfo}" == *:* ]]; then
        printf '%s' "${userinfo}" | base64 -w0 2>/dev/null || printf '%s' "${userinfo}" | base64
        return 0
      fi
      ;;
  esac
  return 1
}

git_transport() {
  local hdr
  if hdr="$(userinfo_basic "${GIT_URL}")"; then
    GIT_CONFIG_COUNT=1 \
    GIT_CONFIG_KEY_0="http.extraHeader" \
    GIT_CONFIG_VALUE_0="Authorization: Basic ${hdr}" \
    git_quiet "$@"
  else
    git_quiet "$@"
  fi
}

SAFE_URL="$(credential_free_url "${GIT_URL}")"
mkdir -p "$(dirname "${CACHE_ROOT}")"
if [[ -d "${CACHE_ROOT}/.git" ]]; then
  log "update ${CACHE_ROOT}"
  git_quiet -C "${CACHE_ROOT}" remote set-url origin "${SAFE_URL}" || true
  if ! git_transport -C "${CACHE_ROOT}" fetch --depth 1 --quiet origin; then
    log "ERROR: fetch failed (grant Cloud Agent token access to the meta-skills repo)"
    exit 1
  fi
  if ! git_quiet -C "${CACHE_ROOT}" checkout --force --quiet FETCH_HEAD; then
    log "ERROR: checkout failed"
    exit 1
  fi
else
  log "clone ChefGroep skills"
  rm -rf "${CACHE_ROOT:?}"
  if ! git_transport clone --depth 1 --quiet "${SAFE_URL}" "${CACHE_ROOT}"; then
    log "ERROR: clone failed (grant Cloud Agent token access to the meta-skills repo)"
    exit 1
  fi
  git_quiet -C "${CACHE_ROOT}" remote set-url origin "${SAFE_URL}" || true
fi

if [[ -x "${CACHE_ROOT}/sync.sh" ]]; then
  log "run upstream sync.sh"
  (cd "${CACHE_ROOT}" && unset CHEFGROEP_SKILLS_GIT_URL && ./sync.sh)
elif [[ -x "${CACHE_ROOT}/scripts/sync.sh" ]]; then
  log "run upstream scripts/sync.sh"
  (cd "${CACHE_ROOT}" && unset CHEFGROEP_SKILLS_GIT_URL && ./scripts/sync.sh)
fi

rm -rf "${PLUGIN_DEST:?}"
mkdir -p "${PLUGIN_DEST}"
copied=0
for component in skills commands agents rules hooks assets mcp.json .mcp.json .cursor-plugin .claude-plugin; do
  src="${CACHE_ROOT}/${component}"
  if [[ -e "${src}" ]]; then
    cp -a "${src}" "${PLUGIN_DEST}/${component}"
    copied=$((copied + 1))
  fi
done
if [[ ! -d "${PLUGIN_DEST}/skills" && -d "${CACHE_ROOT}/.cursor/skills" ]]; then
  cp -a "${CACHE_ROOT}/.cursor/skills" "${PLUGIN_DEST}/skills"
  copied=$((copied + 1))
fi

mkdir -p "${REPO_DIR}/.cursor/plugins/installed"
export PLUGIN_NAME PLUGIN_DEST
node --input-type=module - <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
const dest = process.env.PLUGIN_DEST;
const name = process.env.PLUGIN_NAME;
const manifest = path.join(path.dirname(dest), 'installed', 'manifest.json');
let payload = {};
try { payload = JSON.parse(fs.readFileSync(manifest, 'utf8')); } catch {}
payload.version = 1;
payload.generated_at = new Date().toISOString();
payload.plugins = { ...(payload.plugins || {}), [name]: dest };
fs.mkdirSync(path.dirname(manifest), { recursive: true });
fs.writeFileSync(manifest, JSON.stringify(payload, null, 2) + '\n');
NODE

log "done (plugin components=${copied}; dest=${PLUGIN_DEST})"
