#!/usr/bin/env bash
# Provision Chromium's shared libraries without root.
#
# The disposable OCI workers deny egress to the plain-HTTP Ubuntu archive, so
# the default apt lists stay empty. Try the same archive over HTTPS (and a
# couple of mirrors) from job-local state, download the dependency closure,
# and expose only the libraries the host does not already provide.
#
# Prints the shim directory on stdout; diagnostics go to stderr.
set -euo pipefail

if [[ $# -ne 1 || -z "$1" ]]; then
  printf 'usage: %s <chromium-executable>\n' "${0##*/}" >&2
  exit 2
fi

BROWSER="$1"
if [[ ! -x "$BROWSER" ]]; then
  printf 'error: browser is not executable: %s\n' "$BROWSER" >&2
  exit 2
fi

BASE="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
DEPS="$BASE/chromium-deps"
APT="$BASE/apt"
SHIM="$BASE/chromium-libs"
SOURCES="$APT/sources.list"

rm -rf "$DEPS" "$APT" "$SHIM"
mkdir -p "$DEPS" "$APT/lists/partial" "$APT/cache/archives/partial" "$SHIM"

probe() {
  curl -sS -o /dev/null -w '%{http_code}' --max-time 12 "$1" 2>/dev/null || printf 'ERR'
}
printf 'egress archive=%s security=%s azure=%s kernel=%s mcr=%s\n' \
  "$(probe https://archive.ubuntu.com/ubuntu/dists/noble/InRelease)" \
  "$(probe https://security.ubuntu.com/ubuntu/dists/noble-security/InRelease)" \
  "$(probe https://azure.archive.ubuntu.com/ubuntu/dists/noble/InRelease)" \
  "$(probe https://mirrors.edge.kernel.org/ubuntu/dists/noble/InRelease)" \
  "$(probe https://mcr.microsoft.com/v2/)" >&2

APT_OPTS=(
  -o "Dir::State::lists=$APT/lists"
  -o "Dir::Cache=$APT/cache"
  -o "APT::Sandbox::User=$(id -un)"
  -o "Acquire::Retries=2"
  -o "Acquire::Languages=none"
  -o "Acquire::http::Timeout=15"
  -o "Acquire::https::Timeout=15"
  -o "Dir::Etc::sourcelist=$SOURCES"
  -o "Dir::Etc::sourceparts=-"
)

write_sources() {
  local base="$1" security="$2"
  {
    printf 'deb %s noble main universe\n' "$base"
    printf 'deb %s noble-updates main universe\n' "$base"
    printf 'deb %s noble-security main universe\n' "$security"
  } > "$SOURCES"
}

has_package() {
  apt-cache "${APT_OPTS[@]}" show libasound2t64 >/dev/null 2>&1 ||
    apt-cache "${APT_OPTS[@]}" show libasound2 >/dev/null 2>&1
}

mirror_ok=0
for pair in \
  "https://archive.ubuntu.com/ubuntu|https://security.ubuntu.com/ubuntu" \
  "https://azure.archive.ubuntu.com/ubuntu|https://security.ubuntu.com/ubuntu" \
  "https://mirrors.edge.kernel.org/ubuntu|https://mirrors.edge.kernel.org/ubuntu"; do
  base="${pair%%|*}"
  security="${pair##*|}"
  write_sources "$base" "$security"
  rm -rf "$APT/lists"
  mkdir -p "$APT/lists/partial"
  if apt-get "${APT_OPTS[@]}" update >"$APT/update.log" 2>&1 && has_package; then
    printf 'apt mirror ok: %s\n' "$base" >&2
    mirror_ok=1
    break
  fi
  printf 'apt mirror unusable: %s\n' "$base" >&2
  tail -n 3 "$APT/update.log" >&2 || true
done

if [[ "$mirror_ok" != 1 ]]; then
  # A runner image may already ship usable system lists.
  APT_OPTS=(-o "Acquire::Retries=2")
  if apt-cache show libasound2t64 >/dev/null 2>&1 || apt-cache show libasound2 >/dev/null 2>&1; then
    printf '%s\n' 'using preloaded system apt lists' >&2
    mirror_ok=1
  fi
fi

if [[ "$mirror_ok" != 1 ]]; then
  printf '%s\n' 'no usable apt mirror; unresolved Chromium libraries:' >&2
  ldd "$BROWSER" | grep -F 'not found' >&2 || true
  exit 1
fi

pick_pkg() {
  local candidate
  for candidate in "$@"; do
    if apt-cache "${APT_OPTS[@]}" show "$candidate" >/dev/null 2>&1; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  printf 'missing package: %s\n' "$*" >&2
  return 1
}

ROOTS=(
  "$(pick_pkg libasound2t64 libasound2)"
  "$(pick_pkg libatk-bridge2.0-0t64 libatk-bridge2.0-0)"
  "$(pick_pkg libatk1.0-0t64 libatk1.0-0)"
  "$(pick_pkg libatspi2.0-0t64 libatspi2.0-0)"
  "$(pick_pkg libglib2.0-0t64 libglib2.0-0)"
  "$(pick_pkg libcups2t64 libcups2)"
  libcairo2 libdbus-1-3 libdrm2 libgbm1 libnspr4 libnss3
  libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1
  libxext6 libxfixes3 libxkbcommon0 libxrandr2
  libfontconfig1 libfreetype6
)

mapfile -t PACKAGES < <(
  apt-cache "${APT_OPTS[@]}" depends --recurse \
    --no-recommends --no-suggests --no-conflicts --no-breaks \
    --no-replaces --no-enhances --no-pre-depends "${ROOTS[@]}" |
    grep -E '^[a-z0-9][a-z0-9+.-]*(:[a-z0-9]+)?$' |
    sort -u
)
printf 'chromium packages=%s\n' "${#PACKAGES[@]}" >&2

cd "$DEPS"
if ! apt-get "${APT_OPTS[@]}" download "${PACKAGES[@]}" >"$APT/download.log" 2>&1; then
  tail -n 50 "$APT/download.log" >&2
  exit 1
fi
for deb in ./*.deb; do
  dpkg-deb --extract "$deb" "$DEPS/root"
done

# Only add libraries the host does not already provide. Host glibc and core
# runtime libraries remain authoritative.
while IFS= read -r lib; do
  libname="$(basename "$lib")"
  if ! ldconfig -p 2>/dev/null | grep -Fq " $libname "; then
    ln -sf "$lib" "$SHIM/$libname"
  fi
done < <(find "$DEPS/root" \( -type f -o -type l \) -name '*.so*' -print)

export LD_LIBRARY_PATH="$SHIM"
missing="$(ldd "$BROWSER" | grep -F 'not found' || true)"
if [[ -n "$missing" ]]; then
  printf '%s\n' "$missing" >&2
  printf '%s\n' 'Chromium still has unresolved shared libraries' >&2
  exit 1
fi

printf '%s\n' "$SHIM"
