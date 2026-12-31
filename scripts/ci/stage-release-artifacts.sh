#!/usr/bin/env bash
set -euo pipefail

mode="${1:?mode required (prepare|try-reuse-image|finalize)}"
shift

case "$mode" in
  prepare)
    : "${TAG:?release tag verification did not export TAG}"
    : "${SOURCE_SHA:?release tag verification did not export SOURCE_SHA}"
    : "${MAIN_SHA:?main dispatch verification did not export MAIN_SHA}"
    : "${COMMANDER_RELEASE_MCP_URL:?configure the approved authenticated HTTPS MCP endpoint}"
    if [[ -z "${COMMANDER_OPENAI_APP_ID:-}" ]]; then unset COMMANDER_OPENAI_APP_ID; fi
    RELEASES="$(gh release list --limit 1000 --json tagName,isDraft,createdAt)"
    node scripts/check-release-publish-gates.mjs --verify-monotonic --tag="$TAG" --releases-json="$RELEASES"
    ROLLBACK="$(node scripts/check-release-publish-gates.mjs --print-rollback --tag="$TAG" --releases-json="$RELEASES")"
    notes="dist/release-notes.md"
    : > "$notes"
    assets=()
    read -ra targets <<< "$RELEASE_TARGETS"
    for target in "${targets[@]}"; do
      mapfile -t candidates < <(find dist -maxdepth 1 -type f -name "chefgroep-commander-*-${target}.tar.gz")
      [[ ${#candidates[@]} -eq 1 ]] || { echo "expected exactly one artifact for $target" >&2; exit 1; }
      artifact="${candidates[0]}"
      manifest_dir="$RUNNER_TEMP/manifest-$target"
      mkdir -p "$manifest_dir"
      tar -xzf "$artifact" -C "$manifest_dir" ./release-manifest.json ./SHA256SUMS
      node scripts/check-release-publish-gates.mjs \
        --tag="$TAG" --commit="$SOURCE_SHA" --main-ref="$MAIN_SHA" \
        --manifest="$manifest_dir/release-manifest.json" --native-target="$target" \
        --artifact="$artifact" --sha256-file="$artifact.sha256"
      sums="dist/$(basename "$artifact").SHA256SUMS"
      cp "$manifest_dir/SHA256SUMS" "$sums"
      node scripts/write-release-notes.mjs "$manifest_dir/release-manifest.json" "$manifest_dir/notes.md" "$TAG" "$ROLLBACK"
      cat "$manifest_dir/notes.md" >> "$notes"
      assets+=("$artifact" "$artifact.sha256" "$sums")
    done
    [[ $(find dist -maxdepth 1 -name '*.tar.gz' | wc -l) -eq ${#targets[@]} ]] || { echo 'unexpected release artifact' >&2; exit 1; }
    plugin_root="$RUNNER_TEMP/commander-plugin-$SOURCE_SHA"
    COMMANDER_RELEASE_SOURCE_SHA="$SOURCE_SHA" node scripts/package-chatgpt-plugin.mjs --mcp-url "$COMMANDER_RELEASE_MCP_URL" --out "$plugin_root"
    plugin="dist/chefgroep-commander-plugin-${TAG}.tar.gz"
    epoch="$(git show -s --format=%ct "$SOURCE_SHA")"
    tar --sort=name --mtime="@$epoch" --owner=0 --group=0 --numeric-owner -C "$plugin_root" -cf - . | gzip -n > "$plugin"
    (cd dist || exit 1; sha256sum "$(basename "$plugin")" > "$(basename "$plugin").sha256")
    assets+=("$plugin" "$plugin.sha256")
    skill_count="$(node -e 'const m=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.skills.length));' "$plugin_root/release-manifest.json")"
    printf '%s' "$skill_count" > dist/.plugin-skill-count
    node -e 'require("fs").writeFileSync("dist/staged-assets.json", JSON.stringify(process.argv.slice(1), null, 2) + "\n");' "${assets[@]}"
    ;;
  try-reuse-image)
    expected_image="ghcr.io/${GITHUB_REPOSITORY,,}"
    existing_id="$(gh api --paginate --slurp "repos/${GITHUB_REPOSITORY}/releases?per_page=100" | node -e '
      const fs = require("node:fs");
      const [tag, sha] = process.argv.slice(1);
      const matches = JSON.parse(fs.readFileSync(0, "utf8")).flat().filter((r) => r.tag_name === tag);
      if (matches.length !== 1) process.exit(0);
      const rel = matches[0];
      if (!rel.draft || rel.prerelease || rel.target_commitish !== sha || rel.author?.login !== "github-actions[bot]") process.exit(0);
      const asset = (rel.assets || []).find((a) => a.name === "release-image.json" && a.state === "uploaded");
      if (asset && Number.isSafeInteger(asset.id)) process.stdout.write(String(asset.id));
    ' "$TAG" "$SOURCE_SHA")"
    [[ -n "$existing_id" ]] || exit 1
    gh api -H 'Accept: application/octet-stream' "repos/${GITHUB_REPOSITORY}/releases/assets/${existing_id}" > dist/release-image.json
    reused_digest="$(node -e '
      const fs = require("node:fs");
      const [file, image, tag, sha] = process.argv.slice(1);
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      if (meta.image !== image || meta.tag !== tag || meta.source_sha !== sha || !/^sha256:[0-9a-f]{64}$/.test(meta.digest || "")) process.exit(1);
      process.stdout.write(meta.digest);
    ' dist/release-image.json "$expected_image" "$TAG" "$SOURCE_SHA")"
    docker manifest inspect "${expected_image}@${reused_digest}" >/dev/null
    ;;
  finalize)
    skill_count="$(cat dist/.plugin-skill-count)"
    rm -f dist/.plugin-skill-count
    printf '\nPlugin skills: %s first-party workflows. Both container architectures were probed before registry writes; see release-image.json for host architecture and emulation. Real ChatGPT acceptance remains a separate gate.\n' "$skill_count" >> dist/release-notes.md
    node -e '
      const fs = require("node:fs");
      const list = JSON.parse(fs.readFileSync("dist/staged-assets.json", "utf8"));
      list.push("dist/release-image.json");
      fs.writeFileSync("dist/staged-assets.json", JSON.stringify(list, null, 2) + "\n");
      const meta = JSON.parse(fs.readFileSync("dist/release-image.json", "utf8"));
      if (!meta.image || !/^sha256:[0-9a-f]{64}$/.test(meta.digest || "")) process.exit(1);
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `release_image=${meta.image}\nrelease_image_digest=${meta.digest}\n`);
    '
    ;;
  *)
    echo "unknown mode: $mode" >&2
    exit 2
    ;;
esac
