#!/usr/bin/env bash
# Root-side bootstrap for the trusted, rootless Commander publisher on bc-edge-1.
# Run as: bootstrap-bc-publisher.sh prepare|register
# Registration token is read from stdin only during the register phase.
set -euo pipefail
umask 077

readonly USER_NAME=ghr-commander-publisher
readonly HOME_DIR=/home/ghr-commander-publisher
readonly ORG_URL=https://github.com/GroepOnline
readonly RUNNER_GROUP=commander-release-publisher
readonly RUNNER_NAME=bc-edge-1-commander-publisher
readonly RUNNER_VERSION=2.337.0
readonly RUNNER_SHA256=9b1dc70626422526e3c94767cf024896beb15da5342a3f4819bf2feac13e0393
readonly DOCKER_VERSION='5:29.9.0-1~ubuntu.24.04~noble'
readonly CONTAINERD_VERSION='2.4.1-2~ubuntu.24.04~noble'
readonly BUILDX_VERSION='0.38.0-1~ubuntu.24.04~noble'
readonly DOCKER_KEY_FINGERPRINT=9DC858229FC7DD38854AE2D88D81803C0EBFCD88
readonly DOWNLOAD_CACHE=/root/.cache/commander-publisher-downloads-20261011
readonly QEMU_DEB_URL='https://deb.debian.org/debian/pool/main/q/qemu/qemu-user_10.0.2+ds-2+deb13u1~bpo12+1_arm64.deb'
readonly QEMU_DEB_SHA256=b98c7b86ae9c69d0a28e834f2d8e1d1edb57e9ed355cfb5eae4e72c7eef73b37
readonly QEMU_BINARY=/usr/local/libexec/chefgroep-commander/x86_64-binfmt-P
readonly QEMU_BINARY_SHA256=9ec48b0f4e6faa448204baca4a0761f3527bb8d48a422f23f582c6bc81090558
readonly LABELS=artifact-builder,release-publisher,commander-publisher-rootless
readonly RUNNER_DIR="$HOME_DIR/runtime/actions-runner"
readonly RUNNER_UNIT=actions.runner.GroepOnline.bc-edge-1-commander-publisher.service
readonly RUNNER_ENV=/etc/chefgroep-commander-publisher/runner.env

die() { printf 'bootstrap-bc-publisher: %s\n' "$*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die 'must run as root'; }

verify_target() {
  [ "$(hostname -s)" = bc-edge-1 ] || die 'refusing host other than bc-edge-1'
  [ "$(uname -m)" = aarch64 ] || die 'requires native aarch64'
  # shellcheck disable=SC1091
  . /etc/os-release
  [ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = 24.04 ] || die 'requires Ubuntu 24.04'
  [ "$(dpkg --print-architecture)" = arm64 ] || die 'requires arm64 dpkg architecture'
  [ "$(stat -fc %T /sys/fs/cgroup)" = cgroup2fs ] || die 'requires cgroup v2'
  for unit in docker.service docker.socket containerd.service; do
    if systemctl is-active --quiet "$unit"; then
      die "$unit is active; refusing to affect an existing system daemon"
    fi
  done
  [ ! -S /var/run/docker.sock ] || die 'rootful Docker socket already exists; refusing to alter host state'
}

install_prerequisites() {
  local packages=() p
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
  for p in ca-certificates curl gnupg jq git uidmap slirp4netns fuse-overlayfs \
    dbus-user-session qemu-user-static binfmt-support apparmor apparmor-utils; do
    dpkg-query -W -f='${db:Status-Abbrev}' "$p" 2>/dev/null | grep -q '^ii ' || packages+=("$p")
  done
  if ((${#packages[@]})); then
    apt-get update
    apt-get install -y --no-install-recommends "${packages[@]}"
  fi
}

install_docker_repository() {
  local key_tmp fingerprint
  install -d -m 0755 /etc/apt/keyrings
  key_tmp="$(mktemp /etc/apt/keyrings/commander-docker.XXXXXX.asc)"
  trap 'rm -f "${key_tmp:-}"' RETURN
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o "$key_tmp"
  fingerprint="$(gpg --show-keys --with-colons "$key_tmp" | awk -F: '$1 == "fpr" { print toupper($10); exit }')"
  [ "$fingerprint" = "$DOCKER_KEY_FINGERPRINT" ] || die 'Docker signing-key fingerprint mismatch'
  if [ -e /etc/apt/keyrings/commander-docker.asc ]; then
    local existing
    existing="$(gpg --show-keys --with-colons /etc/apt/keyrings/commander-docker.asc | awk -F: '$1 == "fpr" { print toupper($10); exit }')"
    [ "$existing" = "$DOCKER_KEY_FINGERPRINT" ] || die 'existing Commander Docker key does not match official fingerprint'
  else
    install -m 0644 "$key_tmp" /etc/apt/keyrings/commander-docker.asc
  fi
  rm -f "$key_tmp"
  trap - RETURN
  cat > /etc/apt/sources.list.d/commander-docker.sources <<'EOF'
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: noble
Components: stable
Architectures: arm64
Signed-By: /etc/apt/keyrings/commander-docker.asc
EOF
  chmod 0644 /etc/apt/sources.list.d/commander-docker.sources
  apt-get update
}

install_docker() {
  # Prevent package post-install scripts from activating the rootful daemon.
  # This masks only Docker's own units, after confirming none was active.
  systemctl mask docker.service docker.socket containerd.service
  install_docker_repository
  apt-get install -y --no-install-recommends \
    "docker-ce=$DOCKER_VERSION" \
    "docker-ce-cli=$DOCKER_VERSION" \
    "docker-ce-rootless-extras=$DOCKER_VERSION" \
    "containerd.io=$CONTAINERD_VERSION" \
    "docker-buildx-plugin=$BUILDX_VERSION"
  for unit in docker.service docker.socket containerd.service; do
    systemctl is-active --quiet "$unit" && die "$unit unexpectedly started during apt install"
    systemctl is-enabled --quiet "$unit" && die "$unit unexpectedly enabled during apt install"
  done
  [ -x /usr/bin/dockerd-rootless-setuptool.sh ] || die 'rootless setup tool missing'
  [ -x /usr/bin/rootlesskit ] || die 'rootlesskit missing'
  # Ubuntu 24.04 needs the package-provided rootlesskit userns profile.
  verify_rootlesskit_profile load-if-needed
}

verify_rootlesskit_profile() {
  [ -r /etc/apparmor.d/rootlesskit ] || die 'Ubuntu rootlesskit AppArmor profile file missing'
  grep -Eq '^profile rootlesskit /usr/bin/rootlesskit flags=\(unconfined\) \{' /etc/apparmor.d/rootlesskit || die 'rootlesskit profile executable or flags differ'
  grep -Eq '^[[:space:]]*userns,[[:space:]]*$' /etc/apparmor.d/rootlesskit || die 'rootlesskit profile does not grant targeted userns access'
  if ! grep -Eq '^rootlesskit \(unconfined\)$' /sys/kernel/security/apparmor/profiles; then
    [ "${1:-}" = load-if-needed ] || die 'rootlesskit AppArmor profile is not loaded'
    apparmor_parser -r /etc/apparmor.d/rootlesskit
  fi
  grep -Eq '^rootlesskit \(unconfined\)$' /sys/kernel/security/apparmor/profiles || die 'rootlesskit AppArmor profile is not loaded'
}

ensure_account() {
  local home_parent_mode
  [ ! -L /home ] && [ "$(stat -c %u /home)" = 0 ] || die 'home ancestor must be root-owned and real'
  home_parent_mode="$(stat -c %a /home)"
  (( (8#$home_parent_mode & 0022) == 0 )) || die 'home ancestor must not be writable by other users'
  [ ! -L "$HOME_DIR" ] || die 'publisher home must not be a symlink'
  if ! id "$USER_NAME" >/dev/null 2>&1; then
    useradd --create-home --user-group --home-dir "$HOME_DIR" --shell /bin/bash "$USER_NAME"
  fi
  [ "$(getent passwd "$USER_NAME" | cut -d: -f6)" = "$HOME_DIR" ] || die 'publisher account home mismatch'
  [ "$(getent passwd "$USER_NAME" | cut -d: -f7)" = /bin/bash ] || die 'publisher account shell mismatch'
  local uid primary_gid
  uid="$(id -u "$USER_NAME")"; primary_gid="$(id -g "$USER_NAME")"
  ((uid >= 1000)) || die 'publisher account must have a dedicated non-system UID'
  [ "$(getent group "$USER_NAME" | cut -d: -f3)" = "$primary_gid" ] || die 'publisher requires a private primary group'
  local groups
  groups="$(id -nG "$USER_NAME")"
  [ "$groups" = "$USER_NAME" ] || die 'publisher account must use only its private primary group'
  local members
  members="$(getent group "$USER_NAME" | cut -d: -f4)"
  [[ -z "$members" || "$members" = "$USER_NAME" ]] || die 'publisher primary group has other members'
  for group in sudo docker lxd adm admin wheel; do
    [[ " $groups " != *" $group "* ]] || die "publisher account has forbidden group $group"
  done
  # The root-controlled /home ancestor prevents replacement of this top-level
  # inode. Every descendant mutation runs as the publisher, never root.
  install -d -o "$USER_NAME" -g "$USER_NAME" -m 0700 "$HOME_DIR"
  chmod 0700 "$HOME_DIR"
  runuser -u "$USER_NAME" -- install -d -m 0700 "$HOME_DIR/bin" "$HOME_DIR/runtime"
}

ensure_subids() {
  local start end file
  for file in /etc/subuid /etc/subgid; do touch "$file"; chmod 0644 "$file"; done
  local uline gline
  uline="$(awk -F: -v u="$USER_NAME" '$1==u { print $2 ":" $3 }' /etc/subuid)"
  gline="$(awk -F: -v u="$USER_NAME" '$1==u { print $2 ":" $3 }' /etc/subgid)"
  if [ -n "$uline" ] || [ -n "$gline" ]; then
    [ "$uline" = "$gline" ] || die 'existing subordinate UID/GID ranges are missing or differ'
    [ "$(printf '%s\n' "$uline" | wc -l)" -eq 1 ] || die 'multiple subordinate ranges exist'
    [ "${uline#*:}" = 65536 ] || die 'existing subordinate range is not 65536 IDs'
    verify_subids
    return
  fi
  start=200000; end=$((start + 65535))
  while ((end < 4294967295)); do
    local free=true
    for file in /etc/subuid /etc/subgid; do
      if awk -F: -v s="$start" -v e="$end" '($2 <= e) && (($2 + $3 - 1) >= s) { found=1 } END { exit !found }' "$file"; then free=false; break; fi
    done
    $free && break
    start=$((start + 65536)); end=$((start + 65535))
  done
  ((end < 4294967295)) || die 'no non-overlapping subordinate ID range available'
  usermod --add-subuids "$start-$end" --add-subgids "$start-$end" "$USER_NAME"
  verify_subids
  [ "$(awk -F: -v u="$USER_NAME" '$1==u { print $2 ":" $3 }' /etc/subuid)" = "$start:65536" ] || die 'subordinate ID allocation verification failed'
}

verify_subids() {
  local uline gline start end file
  uline="$(awk -F: -v u="$USER_NAME" '$1==u { print $2 ":" $3 }' /etc/subuid)"
  gline="$(awk -F: -v u="$USER_NAME" '$1==u { print $2 ":" $3 }' /etc/subgid)"
  [ -n "$uline" ] && [ "$uline" = "$gline" ] && [ "${uline#*:}" = 65536 ] || die 'publisher subordinate UID/GID ranges are missing or inconsistent'
  [ "$(printf '%s\n' "$uline" | wc -l)" -eq 1 ] || die 'publisher has multiple subordinate ID ranges'
  start="${uline%:*}"; end=$((start + 65535))
  for file in /etc/subuid /etc/subgid; do
    if awk -F: -v u="$USER_NAME" -v s="$start" -v e="$end" '$1!=u && ($2 <= e) && (($2 + $3 - 1) >= s) { found=1 } END { exit !found }' "$file"; then
      die "publisher subordinate ID range overlaps another account in $file"
    fi
  done
}

configure_resource_slice() {
  local uid slice_dir
  uid="$(id -u "$USER_NAME")"
  slice_dir="/etc/systemd/system/user-$uid.slice.d"
  install -d -m 0755 "$slice_dir"
  cat > "$slice_dir/commander-publisher.conf" <<'EOF'
[Slice]
CPUQuota=60%
MemoryMax=3G
TasksMax=1536
EOF
  chmod 0644 "$slice_dir/commander-publisher.conf"
  systemctl daemon-reload
  loginctl enable-linger "$USER_NAME"
  systemctl start "user@$uid.service"
  [ "$(systemctl show "user-$uid.slice" -p CPUQuotaPerSecUSec --value)" = 600ms ] || die 'publisher slice CPU quota was not applied'
  [ "$(systemctl show "user-$uid.slice" -p MemoryMax --value)" = 3221225472 ] || die 'publisher slice memory cap was not applied'
  [ "$(systemctl show "user-$uid.slice" -p TasksMax --value)" = 1536 ] || die 'publisher slice task cap was not applied'
  [ "$(systemctl show "user@$uid.service" -p Slice --value)" = "user-$uid.slice" ] || die 'publisher user manager is outside the bounded slice'
}

configure_rootless_docker() {
  local uid runtime_dir dropin
  uid="$(id -u "$USER_NAME")"
  runtime_dir="/run/user/$uid"
  [ -d "$runtime_dir" ] || die 'publisher user runtime directory is unavailable'
  [ "$(stat -c %U "$runtime_dir")" = "$USER_NAME" ] || die 'publisher runtime directory owner mismatch'
  [ "$(stat -c %a "$runtime_dir")" = 700 ] || die 'publisher runtime directory is not private'
  # Docker's default group is namespace-mapped. Normalize the host socket
  # after every daemon start, outside that namespace, to the private account.
  dropin="$HOME_DIR/.config/systemd/user/docker.service.d"
  runuser -u "$USER_NAME" -- install -d -m 0700 \
    "$HOME_DIR/.config" "$HOME_DIR/.config/systemd" \
    "$HOME_DIR/.config/systemd/user" "$dropin"
  # Removing/replacing a publisher-owned file under that UID cannot follow a
  # malicious home-tree symlink with root's filesystem authority.
  # shellcheck disable=SC2016
  runuser -u "$USER_NAME" -- bash -c 'set -euo pipefail; umask 077; rm -f "$1"; cat > "$1"; chmod 0600 "$1"' _ "$dropin/commander-socket.conf" <<EOF
[Service]
ExecStartPost=/usr/bin/chgrp $USER_NAME $runtime_dir/docker.sock
ExecStartPost=/usr/bin/chmod 0600 $runtime_dir/docker.sock
EOF
  local user_env=(env XDG_RUNTIME_DIR="$runtime_dir" DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime_dir/bus")
  if runuser -u "$USER_NAME" -- "${user_env[@]}" systemctl --user is-active --quiet docker.service; then
    [ -z "$(runuser -u "$USER_NAME" -- env DOCKER_HOST="unix://$runtime_dir/docker.sock" docker ps -q)" ] || die 'refusing to reconcile Docker while publisher containers are running'
    runuser -u "$USER_NAME" -- "${user_env[@]}" systemctl --user daemon-reload
    runuser -u "$USER_NAME" -- "${user_env[@]}" systemctl --user restart docker.service
  fi
  runuser -u "$USER_NAME" -- env HOME="$HOME_DIR" XDG_RUNTIME_DIR="$runtime_dir" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime_dir/bus" \
    /usr/bin/dockerd-rootless-setuptool.sh install
  # Keep a stable runner endpoint while the socket itself remains owner-only.
  [ ! -L "$(dirname "$RUNNER_ENV")" ] || die 'runner system configuration must not be a symlink'
  install -d -o root -g root -m 0755 "$(dirname "$RUNNER_ENV")"
  local env_tmp
  env_tmp="$(mktemp "$(dirname "$RUNNER_ENV")/.runner-env.XXXXXX")"
  cat > "$env_tmp" <<EOF
DOCKER_HOST=unix://$runtime_dir/docker.sock
EOF
  chown root:"$USER_NAME" "$env_tmp"
  chmod 0440 "$env_tmp"
  mv -f "$env_tmp" "$RUNNER_ENV"
  runuser -u "$USER_NAME" -- rm -f "$HOME_DIR/runtime/runner.env"
  verify_rootless_docker
}

verify_rootless_docker() {
  local uid runtime_dir socket socket_mode socket_group
  uid="$(id -u "$USER_NAME")"
  runtime_dir="/run/user/$uid"
  [ -d "$runtime_dir" ] || die 'publisher user runtime directory is unavailable'
  [ "$(stat -c %U "$runtime_dir")" = "$USER_NAME" ] || die 'publisher runtime directory owner mismatch'
  [ "$(stat -c %a "$runtime_dir")" = 700 ] || die 'publisher runtime directory is not private'
  socket="$runtime_dir/docker.sock"
  [ -S "$socket" ] || die 'rootless Docker socket did not start'
  [ "$(stat -c %U "$socket")" = "$USER_NAME" ] || die 'rootless socket owner mismatch'
  socket_mode="$(stat -c %a "$socket")"; socket_group="$(stat -c %G "$socket")"
  [[ "$socket_mode" = 600 || "$socket_mode" = 660 ]] || die 'rootless socket is accessible beyond its private group'
  [ "$socket_group" = "$USER_NAME" ] || die 'rootless socket group is not the publisher private group'
  [ "$(stat -c %U "$RUNNER_ENV")" = root ] || die 'runner endpoint file is not root-owned'
  [ "$(stat -c %G "$RUNNER_ENV")" = "$USER_NAME" ] || die 'runner endpoint file has wrong group'
  [ "$(stat -c %a "$RUNNER_ENV")" = 440 ] || die 'runner endpoint file permissions are not 0440'
  grep -Fxq "DOCKER_HOST=unix://$socket" "$RUNNER_ENV" || die 'runner endpoint does not name the rootless socket'
  timeout 20s runuser -u "$USER_NAME" -- env HOME="$HOME_DIR" XDG_RUNTIME_DIR="$runtime_dir" \
    DOCKER_HOST="unix://$socket" docker info --format '{{json .SecurityOptions}}' | grep -q rootless || die 'Docker daemon is not rootless'
  runuser -u "$USER_NAME" -- env HOME="$HOME_DIR" XDG_RUNTIME_DIR="$runtime_dir" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=$runtime_dir/bus" systemctl --user is-active --quiet docker.service || die 'rootless Docker user service is not active'
}

prepare() {
  need_root; verify_target
  install_prerequisites
  ensure_account
  ensure_subids
  install_docker
  configure_resource_slice
  configure_rootless_docker
  configure_qemu
  printf 'prepare verified: host=%s arch=%s uid=%s rootless-docker=%s\n' \
    "$(hostname -s)" "$(uname -m)" "$(id -u "$USER_NAME")" "$RUNNER_ENV"
}

configure_qemu() {
  # Noble QEMU 8.2 crashes in open_self_maps_2 with Node's address-map activity
  # (upstream #2168). Extract one fixed static emulator, without installing a
  # foreign distro package or adding its APT repository.
  local archive tmp registration binfmt=/proc/sys/fs/binfmt_misc/qemu-x86_64
  [ -z "$(runuser -u "$USER_NAME" -- env DOCKER_HOST="unix:///run/user/$(id -u "$USER_NAME")/docker.sock" docker ps -q)" ] || die 'refusing QEMU reconciliation while publisher containers are running'
  if [ -r "$binfmt" ]; then
    grep -Eq "^interpreter (/usr/libexec/qemu-binfmt/x86_64-binfmt-P|$QEMU_BINARY)$" "$binfmt" || die 'existing x86_64 interpreter is outside the reviewed migration'
  fi
  [ ! -L "$DOWNLOAD_CACHE" ] || die 'QEMU cache must not be a symlink'
  install -d -o root -g root -m 0700 "$DOWNLOAD_CACHE"
  archive="$DOWNLOAD_CACHE/$(basename "$QEMU_DEB_URL")"
  [ ! -L "$archive" ] || die 'QEMU package cache must not be a symlink'
  if [ ! -f "$archive" ]; then
    tmp="$(mktemp "$DOWNLOAD_CACHE/.qemu-package.XXXXXX")"
    curl --retry 3 --retry-all-errors --connect-timeout 15 --max-time 180 -fsSL "$QEMU_DEB_URL" -o "$tmp"
    printf '%s  %s\n' "$QEMU_DEB_SHA256" "$tmp" | sha256sum --check --status || die 'QEMU package checksum mismatch'
    mv "$tmp" "$archive"
  fi
  printf '%s  %s\n' "$QEMU_DEB_SHA256" "$archive" | sha256sum --check --status || die 'QEMU cached package checksum mismatch'
  tmp="$(mktemp "$DOWNLOAD_CACHE/.qemu-binary.XXXXXX")"
  dpkg-deb --fsys-tarfile "$archive" | tar -xOf - ./usr/bin/qemu-x86_64 > "$tmp"
  printf '%s  %s\n' "$QEMU_BINARY_SHA256" "$tmp" | sha256sum --check --status || die 'QEMU extracted binary checksum mismatch'
  [ ! -L "$(dirname "$QEMU_BINARY")" ] && [ ! -L "$QEMU_BINARY" ] || die 'QEMU libexec paths must not be symlinks'
  install -d -o root -g root -m 0755 "$(dirname "$QEMU_BINARY")"
  install -o root -g root -m 0755 "$tmp" "$QEMU_BINARY"
  rm -f "$tmp"
  # The binfmt-P basename makes QEMU consume the kernel-preserved argv[0].
  # /etc overrides exactly this distro file across boots/package upgrades.
  registration=":qemu-x86_64:M::\\x7f\\x45\\x4c\\x46\\x02\\x01\\x01\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x00\\x02\\x00\\x3e\\x00:\\xff\\xff\\xff\\xff\\xff\\xfe\\xfe\\xfc\\xff\\xff\\xff\\xff\\xff\\xff\\xff\\xff\\xfe\\xff\\xff\\xff:$QEMU_BINARY:OPF"
  [ ! -L /etc/binfmt.d/qemu-x86_64.conf ] || die 'QEMU binfmt override must not be a symlink'
  install -d -m 0755 /etc/binfmt.d
  printf '%s\n' "$registration" > /etc/binfmt.d/qemu-x86_64.conf
  chmod 0644 /etc/binfmt.d/qemu-x86_64.conf
  if [ -r "$binfmt" ]; then printf '%s\n' -1 > "$binfmt"; fi
  printf '%s\n' "$registration" > /proc/sys/fs/binfmt_misc/register
  verify_qemu
}

verify_qemu() {
  local binfmt flags
  binfmt=/proc/sys/fs/binfmt_misc/qemu-x86_64
  [ -r "$binfmt" ] || die 'qemu-x86_64 binfmt registration is missing'
  grep -q '^enabled$' "$binfmt" || die 'qemu-x86_64 binfmt registration is disabled'
  flags="$(awk '/^flags:/ { print $2 }' "$binfmt")"
  [[ "$flags" == *F* ]] || die 'qemu-x86_64 binfmt registration lacks fix-binary F flag'
  grep -Fxq "interpreter $QEMU_BINARY" "$binfmt" || die 'x86_64 binfmt does not select the fixed emulator'
  printf '%s  %s\n' "$QEMU_BINARY_SHA256" "$QEMU_BINARY" | sha256sum --check --status || die 'installed QEMU binary checksum mismatch'
  # The binfmt-P invocation rejects ordinary CLI use. Select normal argv[0]
  # only for this version inspection; kernel foreign-exec retains OPF behavior.
  bash -c 'exec -a qemu-x86_64 "$1" --version' _ "$QEMU_BINARY" |
    grep -q '^qemu-x86_64 version 10.0.2 ' || die 'fixed QEMU runtime version mismatch'
}

verify() {
  need_root; verify_target
  [ "$(id -u "$USER_NAME")" -ge 1000 ] || die 'publisher account is missing or has a system UID'
  [ "$(getent passwd "$USER_NAME" | cut -d: -f6)" = "$HOME_DIR" ] || die 'publisher account home mismatch'
  [ "$(stat -c %a "$HOME_DIR")" = 700 ] || die 'publisher home is not private'
  local groups uid uline gline version unit enabled package expected spec
  groups="$(id -nG "$USER_NAME")"
  [ "$groups" = "$USER_NAME" ] || die 'publisher account must use only its private primary group'
  [ "$(getent group "$USER_NAME" | cut -d: -f3)" = "$(id -g "$USER_NAME")" ] || die 'publisher requires a private primary group'
  local members
  members="$(getent group "$USER_NAME" | cut -d: -f4)"
  [[ -z "$members" || "$members" = "$USER_NAME" ]] || die 'publisher primary group has other members'
  for group in sudo docker lxd adm admin wheel; do
    [[ " $groups " != *" $group "* ]] || die "publisher account has forbidden group $group"
  done
  uid="$(id -u "$USER_NAME")"
  verify_subids
  for spec in "docker-ce=$DOCKER_VERSION" "docker-ce-cli=$DOCKER_VERSION" \
    "docker-ce-rootless-extras=$DOCKER_VERSION" "containerd.io=$CONTAINERD_VERSION" \
    "docker-buildx-plugin=$BUILDX_VERSION"; do
    package="${spec%%=*}"; expected="${spec#*=}"
    version="$(dpkg-query -W -f='${Version}' "$package" 2>/dev/null || true)"
    [ "$version" = "$expected" ] || die "$package version does not match the pinned publisher version"
  done
  for unit in docker.service docker.socket containerd.service; do
    enabled="$(systemctl is-enabled "$unit" 2>/dev/null || true)"
    [ "$enabled" = masked ] || die "$unit is not masked from system-daemon activation"
  done
  verify_rootlesskit_profile
  verify_qemu
  [ "$(systemctl show "user-$uid.slice" -p CPUQuotaPerSecUSec --value)" = 600ms ] || die 'publisher slice CPU quota is missing'
  [ "$(systemctl show "user-$uid.slice" -p MemoryMax --value)" = 3221225472 ] || die 'publisher slice memory cap is missing'
  [ "$(systemctl show "user-$uid.slice" -p TasksMax --value)" = 1536 ] || die 'publisher slice task cap is missing'
  systemctl is-active --quiet "user@$uid.service" || die 'publisher user manager is not active'
  verify_rootless_docker
  runner_identity || die 'publisher runner registration does not match required identity'
  for credential in .credentials .credentials_rsaparams; do
    [ -f "$RUNNER_DIR/$credential" ] && [ ! -L "$RUNNER_DIR/$credential" ] || die "runner credential file missing or invalid: $credential"
    [ "$(stat -c %a "$RUNNER_DIR/$credential")" = 600 ] || die "runner credential file permissions are not 0600: $credential"
  done
  systemctl is-active --quiet "$RUNNER_UNIT" || die 'publisher runner service is not active'
  [ "$(systemctl show "$RUNNER_UNIT" -p Slice --value)" = "user-$uid.slice" ] || die 'runner is outside the bounded publisher slice'
  [ "$(systemctl show "$RUNNER_UNIT" -p NoNewPrivileges --value)" = yes ] || die 'runner NoNewPrivileges hardening is missing'
  [ "$(systemctl show "$RUNNER_UNIT" -p ProtectSystem --value)" = strict ] || die 'runner ProtectSystem hardening is missing'
  [ "$(systemctl show "$RUNNER_UNIT" -p ProtectHome --value)" = tmpfs ] || die 'runner ProtectHome hardening is missing'
  [[ "$(systemctl show "$RUNNER_UNIT" -p EnvironmentFiles --value)" == "$RUNNER_ENV "* ]] || die 'runner must consume only its root-managed endpoint file'
  local binds
  binds="$(systemctl show "$RUNNER_UNIT" -p BindPaths --value)"
  [[ "$binds" == *"$HOME_DIR"* && "$binds" == *"/run/user/$uid"* ]] || die 'runner private home/runtime binds are missing'
  [ "$(systemctl show "$RUNNER_UNIT" -p RestrictNamespaces --value)" = yes ] || die 'runner namespace restriction is missing'
  printf 'verify OK: host=%s runner=%s uid=%s arch=%s rootless-docker=true\n' \
    "$(hostname -s)" "$RUNNER_NAME" "$uid" "$(uname -m)"
}

runner_archive() {
  local archive="$DOWNLOAD_CACHE/actions-runner-linux-arm64-$RUNNER_VERSION.tar.gz"
  local tmp
  [ ! -L /root/.cache ] || die 'root cache parent must not be a symlink'
  install -d -o root -g root -m 0700 /root/.cache
  [ "$(stat -c %U /root/.cache)" = root ] || die 'root cache parent must be root-owned'
  [ ! -L "$DOWNLOAD_CACHE" ] || die 'runner archive cache must not be a symlink'
  install -d -o root -g root -m 0700 "$DOWNLOAD_CACHE"
  [ "$(stat -c %U "$DOWNLOAD_CACHE")" = root ] && [ "$(stat -c %a "$DOWNLOAD_CACHE")" = 700 ] || die 'runner archive cache must be root-private'
  if [ -e "$archive" ] || [ -L "$archive" ]; then
    [ -f "$archive" ] && [ ! -L "$archive" ] || die 'runner archive cache entry is not a regular file'
    [ "$(stat -c %U "$archive")" = root ] && [ "$(stat -c %a "$archive")" = 600 ] || die 'runner archive cache entry must be root-owned mode 0600'
    if printf '%s  %s\n' "$RUNNER_SHA256" "$archive" | sha256sum --check --status; then
      printf '%s\n' "$archive"
      return
    fi
  fi
  tmp="$(mktemp "$DOWNLOAD_CACHE/.runner-$RUNNER_VERSION.XXXXXX")"
  trap 'rm -f "${tmp:-}"' RETURN
  curl --retry 3 --retry-all-errors --connect-timeout 15 --max-time 180 -fsSL \
    "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-linux-arm64-$RUNNER_VERSION.tar.gz" \
    -o "$tmp"
  printf '%s  %s\n' "$RUNNER_SHA256" "$tmp" | sha256sum --check --status || die 'Actions runner archive checksum mismatch'
  chmod 0600 "$tmp"
  mv -f "$tmp" "$archive"
  trap - RETURN
  printf '%s\n' "$archive"
}

runner_identity() {
  local marker="$RUNNER_DIR/.runner"
  [ -f "$marker" ] || return 1
  jq -e --arg name "$RUNNER_NAME" --arg url "$ORG_URL" --arg group "$RUNNER_GROUP" \
    '.agentName == $name and .gitHubUrl == $url and .poolName == $group' "$marker" >/dev/null ||
    die 'existing runner registration does not match the required identity'
}

register_runner() {
  need_root; verify_target
  [ -x "$RUNNER_DIR/config.sh" ] || die 'runner not prepared; run prepare first'
  local token=''
  if ! runner_identity; then
    IFS= read -r token || die 'registration token must be provided on stdin'
    [ -n "$token" ] || die 'registration token is empty'
    # Runner v2.337 reads ACTIONS_RUNNER_INPUT_TOKEN, masks it, then removes it.
    # Token travels only on stdin and a short-lived environment input, never argv or unit config.
    # shellcheck disable=SC2016
    printf '%s\n' "$token" | timeout 300s runuser -u "$USER_NAME" -- env HOME="$HOME_DIR" \
      bash -c 'set -euo pipefail; umask 077; cd "$1"; IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN; export ACTIONS_RUNNER_INPUT_TOKEN; exec ./config.sh --unattended --url "$2" --runnergroup "$3" --name "$4" --labels "$5"' \
      _ "$RUNNER_DIR" "$ORG_URL" "$RUNNER_GROUP" "$RUNNER_NAME" "$LABELS"
    unset token
    runner_identity || die 'runner registration identity verification failed'
  fi
  runuser -u "$USER_NAME" -- install -d -m 0700 "$RUNNER_DIR"
  for credential in .credentials .credentials_rsaparams; do
    [ -f "$RUNNER_DIR/$credential" ] && [ ! -L "$RUNNER_DIR/$credential" ] || die "runner credential file missing or invalid: $credential"
    [ "$(stat -c %U "$RUNNER_DIR/$credential")" = "$USER_NAME" ] || die 'runner credential owner differs from publisher'
    runuser -u "$USER_NAME" -- chmod 0600 "$RUNNER_DIR/$credential"
  done
  local uid
  uid="$(id -u "$USER_NAME")"
  cat > "/etc/systemd/system/$RUNNER_UNIT" <<EOF
[Unit]
Description=Commander trusted release publisher runner
After=network-online.target user@$uid.service
Wants=network-online.target
Requires=user@$uid.service

[Service]
Type=simple
User=$USER_NAME
Group=$USER_NAME
WorkingDirectory=$RUNNER_DIR
EnvironmentFile=$RUNNER_ENV
ExecStart=$RUNNER_DIR/run.sh
Restart=always
RestartSec=5
Slice=user-$uid.slice
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=tmpfs
BindPaths=$HOME_DIR /run/user/$uid
ReadWritePaths=$HOME_DIR
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictNamespaces=yes
CapabilityBoundingSet=
AmbientCapabilities=
LockPersonality=true
RestrictSUIDSGID=true
UMask=0077

[Install]
WantedBy=multi-user.target
EOF
  chmod 0644 "/etc/systemd/system/$RUNNER_UNIT"
  systemctl daemon-reload
  systemctl enable --now "$RUNNER_UNIT"
  systemctl is-active --quiet "$RUNNER_UNIT" || die 'publisher runner service did not become active'
  [ "$(systemctl show "$RUNNER_UNIT" -p Slice --value)" = "user-$uid.slice" ] || die 'runner is outside the bounded publisher slice'
  [ "$(systemctl show "$RUNNER_UNIT" -p NoNewPrivileges --value)" = yes ] || die 'runner NoNewPrivileges hardening is missing'
  [ "$(systemctl show "$RUNNER_UNIT" -p ProtectSystem --value)" = strict ] || die 'runner ProtectSystem hardening is missing'
  [ "$(systemctl show "$RUNNER_UNIT" -p ProtectHome --value)" = tmpfs ] || die 'runner ProtectHome hardening is missing'
  [ "$(systemctl show "$RUNNER_UNIT" -p RestrictNamespaces --value)" = yes ] || die 'runner namespace restriction is missing'
  runner_identity
  printf 'register verified: runner=%s group=%s labels=%s host=%s\n' "$RUNNER_NAME" "$RUNNER_GROUP" "$LABELS" "$(hostname -s)"
}

prepare_runner_files() {
  local archive
  archive="$(runner_archive)"
  if [ -e "$RUNNER_DIR" ] || [ -L "$RUNNER_DIR" ]; then
    [ -d "$RUNNER_DIR" ] && [ ! -L "$RUNNER_DIR" ] || die 'runner directory path is not a real directory'
  fi
  if [ -x "$RUNNER_DIR/config.sh" ]; then return; fi
  if [ -e "$RUNNER_DIR" ]; then
    [ -z "$(find "$RUNNER_DIR" -mindepth 1 -print -quit)" ] || die 'runner directory is nonempty but unprepared'
  fi
  runuser -u "$USER_NAME" -- install -d -m 0700 "$RUNNER_DIR"
  cat "$archive" | runuser -u "$USER_NAME" -- tar -xzf - -C "$RUNNER_DIR"
  runuser -u "$USER_NAME" -- chmod 0700 "$RUNNER_DIR"
  [ -x "$RUNNER_DIR/config.sh" ] || die 'Actions runner archive extraction failed'
}

case "${1:-}" in
  prepare)
    prepare
    prepare_runner_files
    printf 'prepare verified: host=%s arch=%s uid=%s rootless-docker=%s runner-cache=%s\n' \
      "$(hostname -s)" "$(uname -m)" "$(id -u "$USER_NAME")" "$RUNNER_ENV" "$DOWNLOAD_CACHE"
    ;;
  register)
    register_runner
    ;;
  verify)
    verify
    ;;
  *) die 'usage: bootstrap-bc-publisher.sh prepare|register|verify' ;;
esac
