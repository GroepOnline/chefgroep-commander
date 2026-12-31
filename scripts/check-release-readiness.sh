#!/usr/bin/env bash
# Read-only preflight: main-dispatch publication owns all release writes.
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
[[ -f scripts/publish-release-images.sh ]] || {
  echo 'image publication script missing' >&2
  exit 1
}
TAG="v${VERSION}"
if [[ -n "${RELEASE_TAG:-}" && "${RELEASE_TAG}" != "$TAG" ]]; then
  echo "release preflight dispatch tag ${RELEASE_TAG} disagrees with main version $TAG; use a matching release version" >&2
  exit 1
fi
if git show-ref --verify --quiet "refs/tags/$TAG"; then
  TAG_SHA="$(git rev-parse --verify "refs/tags/${TAG}^{commit}")"
  if [[ "$TAG_SHA" == "$GITHUB_SHA" ]]; then
    echo "release preflight: existing ${TAG} matches ${GITHUB_SHA}; no tag created"
  else
    git merge-base --is-ancestor "$TAG_SHA" "$GITHUB_SHA" || {
      echo "${TAG} is not an ancestor of ${GITHUB_SHA}; bump version before cutting" >&2
      exit 1
    }
    # Later main may repair publication without moving an immutable source tag.
    # Disable rename detection so both removed source and added docs are checked.
    changes="$(mktemp)"
    trap 'rm -f -- "$changes"' EXIT
    git diff --no-renames --name-only -z "$TAG_SHA" "$GITHUB_SHA" > "$changes"
    while IFS= read -r -d '' changed; do
      case "$changed" in
        .github/workflows/release.yml|.github/workflows/release-artifact.yml|\
        .github/workflows/release-publication-probe.yml|.github/scripts/probe-release-publication.mjs|\
        .github/ISSUE_TEMPLATE/*|.github/pull_request_template.md|.gitignore|README.md|\
        STRATEGY.md|deploy/ci-runners/README.md|.compound-engineering/artifacts/*|\
        .devin/*|docs/*|tests/*|wiki/*|scripts/check-release-readiness.sh|scripts/ci/release-tag-ownership.mjs|scripts/ci/setup-cross-build.sh|scripts/ci/stage-release-artifacts.sh|scripts/ci/stage-release-draft.mjs|scripts/publish-release-images.sh) ;;
        *)
          echo "${TAG} belongs to ${TAG_SHA}; changed product source requires a version bump before cutting" >&2
          exit 1
          ;;
      esac
    done < "$changes"
    echo "release preflight: reuse immutable ${TAG} at ${TAG_SHA}; only publication/docs/tests changed on main; no tag created"
  fi
else
  echo "release preflight: ${TAG} is available for a separately authorized release cut"
fi
echo 'Release publishing remains gated by release-artifact.yml; this check made no changes.'
