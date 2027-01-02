#!/usr/bin/env bash
set -euo pipefail

BIN_DIR="${COMMANDER_CI_BIN_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/commander-ci-tools}"
mkdir -p "$BIN_DIR"

fetch() {
  local url="$1" output="$2" sha256="$3" asset_api_url="${4:-}"
  if ! curl --retry 4 --retry-max-time 180 --retry-all-errors --connect-timeout 15 --max-time 180 -fsSL "$url" -o "$output"; then
    [[ -n "$asset_api_url" ]] || return 1
    echo 'Primary CI tool download failed; trying the pinned official GitHub asset API.' >&2
    rm -f "$output"
    curl --retry 2 --retry-max-time 180 --retry-all-errors --connect-timeout 15 --max-time 180 -fsSL \
      -H 'Accept: application/octet-stream' -H 'X-GitHub-Api-Version: 2022-11-28' \
      "$asset_api_url" -o "$output" || return 1
  fi
  # Integrity failure is terminal; only transport failure may select another route.
  printf '%s  %s\n' "$sha256" "$output" | sha256sum --check --status
}

install_actionlint() {
  local version=1.7.12 archive tmp arch checksum asset_id
  case "$(uname -m)" in
    x86_64) arch=amd64; checksum=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8; asset_id=384924896 ;;
    aarch64 | arm64) arch=arm64; checksum=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6; asset_id=384924897 ;;
    *) echo 'unsupported actionlint tool architecture' >&2; return 1 ;;
  esac
  archive="actionlint_${version}_linux_${arch}.tar.gz"
  tmp="$(mktemp -d)"
  fetch "https://github.com/rhysd/actionlint/releases/download/v${version}/${archive}" \
    "$tmp/$archive" "$checksum" \
    "https://api.github.com/repos/rhysd/actionlint/releases/assets/${asset_id}"
  tar -xzf "$tmp/$archive" -C "$tmp" actionlint
  install -m 0755 "$tmp/actionlint" "$BIN_DIR/actionlint"
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/actionlint" -version | head -n1)" == "$version" ]]
}

install_gitleaks() {
  local version=8.24.2 archive tmp
  archive="gitleaks_${version}_linux_x64.tar.gz"
  tmp="$(mktemp -d)"
  fetch "https://github.com/gitleaks/gitleaks/releases/download/v${version}/${archive}" \
    "$tmp/$archive" fa0500f6b7e41d28791ebc680f5dd9899cd42b58629218a5f041efa899151a8e \
    'https://api.github.com/repos/gitleaks/gitleaks/releases/assets/239806983'
  tar -xzf "$tmp/$archive" -C "$tmp" gitleaks
  install -m 0755 "$tmp/gitleaks" "$BIN_DIR/gitleaks"
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/gitleaks" version)" == 8.24.2 ]]
}

install_zizmor() {
  local version=1.33.1 archive tmp target checksum asset_id
  case "$(uname -m)" in
    x86_64) target=x86_64-unknown-linux-gnu; checksum=3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43; asset_id=780655958 ;;
    aarch64 | arm64) target=aarch64-unknown-linux-gnu; checksum=aa487c792a7cbbe86e4f8dccd3b66de33b3b51813c090aaa0842d7ea08a3fc35; asset_id=780655950 ;;
    *) echo 'unsupported zizmor tool architecture' >&2; return 1 ;;
  esac
  archive="zizmor-${target}.tar.gz"
  tmp="$(mktemp -d)"
  fetch "https://github.com/zizmorcore/zizmor/releases/download/v${version}/${archive}" \
    "$tmp/$archive" "$checksum" \
    "https://api.github.com/repos/zizmorcore/zizmor/releases/assets/${asset_id}"
  tar -xzf "$tmp/$archive" -C "$tmp" zizmor
  install -m 0755 "$tmp/zizmor" "$BIN_DIR/zizmor"
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/zizmor" --version)" == "zizmor ${version}" ]]
}

install_jq() {
  local version=1.7.1 tmp arch checksum
  case "$(uname -m)" in
    x86_64) arch=amd64; checksum=5942c9b0934e510ee61eb3e30273f1b3fe2590df93933a93d7c58b81d19c8ff5 ;;
    aarch64 | arm64) arch=arm64; checksum=4dd2d8a0661df0b22f1bb9a1f9830f06b6f3b8f7d91211a1ef5d7c4f06a8b4a5 ;;
    *) echo 'unsupported jq tool architecture' >&2; return 1 ;;
  esac
  tmp="$(mktemp -d)"
  fetch "https://github.com/jqlang/jq/releases/download/jq-${version}/jq-linux-${arch}" \
    "$tmp/jq" "$checksum"
  install -m 0755 "$tmp/jq" "$BIN_DIR/jq"
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/jq" --version)" == "jq-${version}" ]]
}

install_gh() {
  local version=2.100.0 archive tmp arch checksum asset_id
  case "$(uname -m)" in
    x86_64) arch=amd64; checksum=e4d4bb4498e8d007abe545b6568926793ace1b6447da598294a610018cb164be; asset_id=542974264 ;;
    aarch64) arch=arm64; checksum=ea4e7a581a32ccad6cc7923cb1576ac5859ba4b9a16ab22eb8f8a96e78e2e961; asset_id=542974279 ;;
    *) echo 'unsupported gh tool architecture' >&2; return 1 ;;
  esac
  archive="gh_${version}_linux_${arch}.tar.gz"
  tmp="$(mktemp -d)"
  fetch "https://github.com/cli/cli/releases/download/v${version}/${archive}" \
    "$tmp/$archive" "$checksum" "https://api.github.com/repos/cli/cli/releases/assets/${asset_id}"
  tar -xzf "$tmp/$archive" -C "$tmp"
  install -m 0755 "$tmp/gh_${version}_linux_${arch}/bin/gh" "$BIN_DIR/gh"
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/gh" --version | head -n1)" == "gh version ${version} "* ]]
}

install_cargo_audit() {
  local version=0.23.0 archive tmp target checksum asset_id
  case "$(uname -m)" in
    x86_64) target=x86_64-unknown-linux-gnu; checksum=b77993532b253fcbf550996d7716465ec3d734d4e74e7f87bfb65a19add0fb59; asset_id=731640338 ;;
    aarch64) target=aarch64-unknown-linux-gnu; checksum=00eff3158429b9629abe8748e971f29f99ee53d4cff54a25072cbb15167bdda8; asset_id=731640864 ;;
    *) echo 'unsupported cargo-audit tool architecture' >&2; return 1 ;;
  esac
  archive="cargo-audit-${target}-v${version}.tgz"
  tmp="$(mktemp -d)"
  fetch "https://github.com/rustsec/rustsec/releases/download/cargo-audit/v${version}/${archive}" \
    "$tmp/$archive" "$checksum" "https://api.github.com/repos/rustsec/rustsec/releases/assets/${asset_id}"
  tar -xzf "$tmp/$archive" -C "$tmp"
  install -m 0755 "$tmp/cargo-audit-${target}-v${version}/cargo-audit" "$BIN_DIR/cargo-audit"
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/cargo-audit" --version)" == "cargo-audit ${version}" ]]
}

install_crane() {
  local version=0.22.1 archive tmp arch checksum asset_id
  case "$(uname -m)" in
    x86_64) arch=x86_64; checksum=0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0; asset_id=543544389 ;;
    aarch64 | arm64) arch=arm64; checksum=898c0cff975f898a33e8c4580bdafb0e7c02c7faa33374e946762f97c4ab7110; asset_id=543544372 ;;
    *) echo 'unsupported crane tool architecture' >&2; return 1 ;;
  esac
  archive="go-containerregistry_Linux_${arch}.tar.gz"
  tmp="$(mktemp -d)"
  fetch "https://github.com/google/go-containerregistry/releases/download/v${version}/${archive}" \
    "$tmp/$archive" "$checksum" "https://api.github.com/repos/google/go-containerregistry/releases/assets/${asset_id}"
  tar -xzf "$tmp/$archive" -C "$tmp" crane
  install -m 0755 "$tmp/crane" "$BIN_DIR/crane"
  rm -rf "$tmp"
  local installed_version
  installed_version="$("$BIN_DIR/crane" version)"
  case "$installed_version" in
    "${version}" | "${version}-"* | "${version}+"* | "${version} "*) ;;
    *) echo "unexpected crane version: $installed_version" >&2; return 1 ;;
  esac
}

[[ $# -gt 0 ]] || { echo "usage: $0 actionlint|gitleaks|zizmor|jq|gh|cargo-audit|crane [...]" >&2; exit 2; }
for tool in "$@"; do
  case "$tool" in
    actionlint) install_actionlint ;;
    gitleaks) install_gitleaks ;;
    zizmor) install_zizmor ;;
    jq) install_jq ;;
    gh) install_gh ;;
    cargo-audit) install_cargo_audit ;;
    crane) install_crane ;;
    *) echo "unsupported CI tool: $tool" >&2; exit 2 ;;
  esac
done

if [[ -n "${GITHUB_PATH:-}" ]]; then
  printf '%s\n' "$BIN_DIR" >> "$GITHUB_PATH"
else
  # shellcheck disable=SC2016
  printf 'export PATH=%q:$PATH\n' "$BIN_DIR"
fi
