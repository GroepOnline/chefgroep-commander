#!/usr/bin/env bash
set -euo pipefail
# Called by the trusted main-dispatch publisher after exact-tag artifact gates.
TAG="${1:?tag required}"
SHA="${2:?source SHA required}"
DIST="${3:?verified artifact directory required}"
IMAGE="${4:?registry image name required}"
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && "$SHA" =~ ^[0-9a-f]{40}$ ]] || exit 2
[[ "$IMAGE" =~ ^ghcr\.io/[a-z0-9._-]+/[a-z0-9._-]+$ ]] || exit 2
ROOT="$(git rev-parse --show-toplevel)"
case "$(uname -m)" in
  x86_64) publisher_arch=amd64 ;;
  aarch64) publisher_arch=arm64 ;;
  *) echo 'unsupported publisher architecture' >&2; exit 1 ;;
esac
DIST="$(realpath "$DIST")"
CONTEXT="$(mktemp -d)"
trap 'rm -rf "$CONTEXT"' EXIT
capacity_fail() { echo "image publication capacity: $*" >&2; exit 1; }
require_headroom() {
  local minimum="$1" phase="$2" path report free
  for path in "$DOCKER_ROOT" "$DIST" "$CONTEXT"; do
    report="$(LC_ALL=C df -Pk -- "$path")" || capacity_fail "df failed for $path ($phase)"
    free="$(awk 'NR == 2 { print $4 }' <<< "$report")"
    # Canonical decimal KiB only, bounded below signed-integer overflow.
    [[ "$free" =~ ^(0|[1-9][0-9]{0,14})$ ]] || capacity_fail "free space unreadable for $path ($phase)"
    printf 'Image publication free space: %s KiB (%s; %s)\n' "$free" "$path" "$phase"
    [[ "$free" -ge "$minimum" ]] || capacity_fail "less than $minimum KiB for $path ($phase)"
  done
}
cp "$ROOT/deploy/container/Dockerfile" "$CONTEXT/Dockerfile"
cp "$ROOT/scripts/ci/native-gateway-smoke.mjs" "$CONTEXT/native-gateway-smoke.mjs"
refs=()
artifacts=()
for target in x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu; do
  mapfile -t candidates < <(find "$DIST" -maxdepth 1 -type f -name "chefgroep-commander-*-${target}.tar.gz")
  [[ ${#candidates[@]} -eq 1 ]] || { echo "expected one verified runtime for $target" >&2; exit 1; }
  artifact="${candidates[0]}"
  (cd "$DIST" && sha256sum -c "$(basename "$artifact").sha256")
  artifacts+=("$artifact")
done
for suffix in '' -amd64 -arm64; do
  # Do not silently replace an image from a prior cut or a partial publication.
  # Only the explicit registry 'manifest unknown' response proves absence.
  if docker manifest inspect "$IMAGE:$TAG$suffix" > "$CONTEXT/existing.json" 2> "$CONTEXT/registry-error"; then
    echo "refusing to overwrite existing image $IMAGE:$TAG$suffix" >&2
    exit 1
  fi
  grep -Eq 'manifest unknown|no such manifest' "$CONTEXT/registry-error" || {
    echo 'registry absence could not be verified; refusing publication' >&2; exit 1;
  }
done
DOCKER_ROOT="$(docker info --format '{{.DockerRootDir}}')" || capacity_fail 'Docker root unreadable'
[[ "$DOCKER_ROOT" = /* && -d "$DOCKER_ROOT" ]] || capacity_fail 'Docker root is not an existing absolute directory'
arches=(amd64 arm64)
targets=(x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu)
for index in 0 1; do
  arch="${arches[$index]}"
  require_headroom 4194304 "before $arch image build"
  # Preserve artifact isolation; copy-on-write where supported, normal copy otherwise.
  cp --reflink=auto -- "${artifacts[$index]}" "$CONTEXT/runtime.tar.gz"
  ref="$IMAGE:$TAG-$arch"
  # No RUN, npm install, compilation, host paths or credentials in the context.
  # --load and disabled provenance force a single-platform manifest per arch.
  # Buildx otherwise emits a manifest index with an attestation child; Docker
  # manifest create cannot merge those indexes ("is a manifest list").
  docker buildx build --load --provenance=false --platform="linux/$arch" --label "org.opencontainers.image.version=${TAG#v}" \
    --label "org.opencontainers.image.revision=$SHA" \
    --label "org.opencontainers.image.source=https://github.com/${GITHUB_REPOSITORY:?}" \
    --tag "$ref" "$CONTEXT"
  # The loaded image owns the archive contents now; reclaim only our private staging copy.
  rm -f -- "$CONTEXT/runtime.tar.gz"
  docker run --rm --platform="linux/$arch" --network none --read-only --entrypoint node "$ref" -e '
      const fs = require("node:fs"), crypto = require("node:crypto"), cp = require("node:child_process");
      const manifest = JSON.parse(fs.readFileSync("release-manifest.json"));
      if (manifest.git_sha !== process.argv[1] || manifest.version !== process.argv[2] || manifest.native_target !== process.argv[3]) throw Error("image identity mismatch");
      if (JSON.parse(fs.readFileSync("package.json")).version !== manifest.version) throw Error("image version mismatch");
      const binary = fs.readFileSync(manifest.commanderd_path);
      if (crypto.createHash("sha256").update(binary).digest("hex") !== manifest.commanderd_sha256) throw Error("image native digest mismatch");
      // The native CLI reports usage with exit 2, as the artifact build probe does.
      const probe = cp.spawnSync("./bin/commanderd", [], { encoding: "utf8", timeout: 15000 });
      if (probe.error || probe.status !== 2 || !probe.stderr.includes("usage: commanderd")) throw Error("image native binary unusable");
    ' "$SHA" "${TAG#v}" "${targets[$index]}"
  docker run --rm --platform="linux/$arch" --network none --read-only --tmpfs /tmp:rw,nosuid,size=64m \
      --entrypoint node "$ref" scripts/ci/native-gateway-smoke.mjs ./bin/commanderd
done
# Both images must pass before the first registry write. A later push failure
# remains an explicit partial-publication recovery, never permission to retag.
require_headroom 1048576 'before registry writes'
for arch in "${arches[@]}"; do
  ref="$IMAGE:$TAG-$arch"
  docker push "$ref"
  digest_ref="$(docker image inspect "$ref" --format '{{index .RepoDigests 0}}')"
  [[ "$digest_ref" =~ @sha256:[0-9a-f]{64}$ ]] || { echo 'architecture image digest missing' >&2; exit 1; }
  # Verify the pushed digest is a platform manifest, not an OCI index. A
  # platform-specific tag containing an attestation index must fail closed.
  docker manifest inspect "$digest_ref" > "$CONTEXT/arch-manifest.json"
  node - "$CONTEXT/arch-manifest.json" <<'NODE'
const fs = require('node:fs');
const manifest = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (Array.isArray(manifest.manifests) || !manifest.config || !Array.isArray(manifest.layers)) {
  console.error('architecture digest must be a single-platform image manifest, not a manifest list');
  process.exit(1);
}
NODE
  refs+=("$digest_ref")
done
docker manifest create "$IMAGE:$TAG" "${refs[@]}"
digest="$(docker manifest push "$IMAGE:$TAG" | tail -n 1)"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'image manifest digest missing' >&2; exit 1; }
node - "$DIST/release-image.json" "$IMAGE" "$TAG" "$SHA" "$digest" "$publisher_arch" <<'NODE'
const fs = require('node:fs');
const [file, image, tag, source_sha, digest, publisher_arch] = process.argv.slice(2);
fs.writeFileSync(file, JSON.stringify({ schema_version: 1, image, tag, source_sha, digest,
  platforms: ['linux/amd64', 'linux/arm64'], amd64_runtime_probe: true,
  arm64_image_runtime_probe: true, publisher_arch,
  amd64_runtime_probe_emulated: publisher_arch !== 'amd64',
  arm64_runtime_probe_emulated: publisher_arch !== 'arm64',
  native_artifacts_reused: true }, null, 2) + '\n');
NODE
if [[ -n "${GITHUB_ENV:-}" ]]; then
  echo "RELEASE_IMAGE=$IMAGE" >> "$GITHUB_ENV"
  echo "RELEASE_IMAGE_DIGEST=$digest" >> "$GITHUB_ENV"
fi
