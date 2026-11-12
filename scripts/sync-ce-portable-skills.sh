#!/usr/bin/env bash
#
# Install portable Compound Engineering skills (ce-* and lfg) into
# ~/.agents/skills. Does not enable the native Cursor CE plugin.
# ChefGroep meta (compound-engineering-meta, principle-meta) comes from
# scripts/sync-chefgroep-skills.sh when CHEFGROEP_SKILLS_REPO is set.
#
set -euo pipefail

PIN='1a9f16c45e659d3bcb572b9e73c50aabccdc8b86'
CACHE="${HOME}/.cache/compound-engineering-plugin"
DEST="${HOME}/.agents/skills"
URL='https://github.com/EveryInc/compound-engineering-plugin.git'

mkdir -p "${CACHE}" "${DEST}"
if [[ -d "${CACHE}/.git" ]]; then
  git -C "${CACHE}" fetch --depth 1 origin "${PIN}" >/dev/null 2>&1 || git -C "${CACHE}" fetch --depth 1 origin >/dev/null
  git -C "${CACHE}" checkout --force --quiet "${PIN}" || git -C "${CACHE}" checkout --force --quiet FETCH_HEAD
else
  git clone --depth 1 "${URL}" "${CACHE}"
  git -C "${CACHE}" fetch --depth 1 origin "${PIN}" >/dev/null 2>&1 || true
  git -C "${CACHE}" checkout --force --quiet "${PIN}" 2>/dev/null || true
fi

# Fail closed: every checkout fallback above can leave HEAD on a branch tip.
[[ "$(git -C "${CACHE}" rev-parse HEAD)" == "${PIN}" ]] || {
  echo "ERROR: ${CACHE} HEAD is not the pinned commit ${PIN}" >&2
  exit 1
}

copied=0
shopt -s nullglob
for src in "${CACHE}/skills"/ce-* "${CACHE}/skills/lfg"; do
  [[ -d "${src}" ]] || continue
  name="$(basename "${src}")"
  rm -rf "${DEST:?}/${name:?}"
  cp -a "${src}" "${DEST}/${name}"
  copied=$((copied + 1))
done

if [[ "${copied}" -lt 2 ]]; then
  echo "ERROR: expected ce-* and lfg under ${CACHE}/skills, copied=${copied}" >&2
  exit 1
fi
echo "portable CE skills: ${copied} trees in ${DEST}"
