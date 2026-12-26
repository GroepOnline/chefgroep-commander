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
  local version=1.7.11 archive tmp
  archive="actionlint_${version}_linux_amd64.tar.gz"
  tmp="$(mktemp -d)"
  fetch "https://github.com/rhysd/actionlint/releases/download/v${version}/${archive}" \
    "$tmp/$archive" 900919a84f2229bac68ca9cd4103ea297abc35e9689ebb842c6e34a3d1b01b0a \
    'https://api.github.com/repos/rhysd/actionlint/releases/assets/355827683'
  tar -xzf "$tmp/$archive" -C "$tmp" actionlint
  install -m 0755 "$tmp/actionlint" "$BIN_DIR/actionlint"
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/actionlint" -version | head -n1)" == 1.7.11 ]]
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
  local wheel tmp
  wheel="zizmor-0.10.0-py3-none-manylinux_2_17_x86_64.manylinux2014_x86_64.whl"
  tmp="$(mktemp -d)"
  fetch "https://files.pythonhosted.org/packages/d3/b3/8768f5bcdaaaf48dd9e250400926cae30b02bddd1f5e294fda5d65e79da8/${wheel}" \
    "$tmp/$wheel" 01743f434d8dacd3d4009999e92ddf2952c2138bfc10ab2eb1e2e592f31cb0a2
  python3 - "$tmp/$wheel" "$BIN_DIR/zizmor" <<'PY'
import os
import sys
import zipfile
wheel, output = sys.argv[1:]
member = 'zizmor-0.10.0.data/scripts/zizmor'
with zipfile.ZipFile(wheel) as archive:
    payload = archive.read(member)
with open(output, 'wb') as handle:
    handle.write(payload)
os.chmod(output, 0o755)
PY
  rm -rf "$tmp"
  [[ "$("$BIN_DIR/zizmor" --version)" == 'zizmor 0.10.0' ]]
}

install_jq() {
  local version=1.7.1 tmp arch checksum
  case "$(uname -m)" in
    x86_64) arch=amd64; checksum=5942c9b0934e510ee61eb3e30273f1b3fe2590df93933a93d7c58b81d19c8ff5 ;;
    aarch64) arch=arm64; checksum=4dd2d8a0661df0b22f1bb9a1f9830f06b6f3b8f7d91211a1ef5d7c4f06a8b4a5 ;;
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

[[ $# -gt 0 ]] || { echo "usage: $0 actionlint|gitleaks|zizmor|jq|gh|cargo-audit [...]" >&2; exit 2; }
for tool in "$@"; do
  case "$tool" in
    actionlint) install_actionlint ;;
    gitleaks) install_gitleaks ;;
    zizmor) install_zizmor ;;
    jq) install_jq ;;
    gh) install_gh ;;
    cargo-audit) install_cargo_audit ;;
    *) echo "unsupported CI tool: $tool" >&2; exit 2 ;;
  esac
done

if [[ -n "${GITHUB_PATH:-}" ]]; then
  printf '%s\n' "$BIN_DIR" >> "$GITHUB_PATH"
else
  # shellcheck disable=SC2016
  printf 'export PATH=%q:$PATH\n' "$BIN_DIR"
fi
