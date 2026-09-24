#!/usr/bin/env bash
# Read-only preflight: the existing tag-triggered publisher owns all release writes.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ "${GITHUB_REF:-}" == 'refs/heads/main' ]] || {
  echo 'release preflight requires the main branch' >&2
  exit 2
}
[[ "${GITHUB_SHA:-}" =~ ^[[:xdigit:]]{40}$ ]] || {
  echo 'release preflight requires an exact 40-character event SHA' >&2
  exit 2
}
HEAD_SHA="$(git rev-parse --verify 'HEAD^{commit}')"
[[ "$HEAD_SHA" == "$GITHUB_SHA" ]] || {
  echo 'release preflight checkout is not the exact triggering commit' >&2
  exit 1
}
if ! git diff --quiet HEAD -- package.json package-lock.json Cargo.toml packages; then
  echo 'release preflight requires clean checked-out version manifests' >&2
  exit 1
fi

node scripts/check-version-sync.mjs
VERSION="$(node -p 'require("./package.json").version')"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
  echo 'release preflight requires strict stable SemVer' >&2
  exit 1
}

[[ -f .github/workflows/release-artifact.yml ]] || {
  echo 'trusted artifact publisher missing' >&2
  exit 1
}
TAG="v${VERSION}"
if git show-ref --verify --quiet "refs/tags/$TAG"; then
  TAG_SHA="$(git rev-parse --verify "refs/tags/${TAG}^{commit}")"
  [[ "$TAG_SHA" == "$GITHUB_SHA" ]] || {
    echo "${TAG} belongs to ${TAG_SHA}, not ${GITHUB_SHA}; bump version before cutting" >&2
    exit 1
  }
  echo "release preflight: existing ${TAG} matches ${GITHUB_SHA}; no tag created"
else
  echo "release preflight: ${TAG} is available for a separately authorized release cut"
fi
echo 'Release publishing remains gated by release-artifact.yml; this check made no changes.'
