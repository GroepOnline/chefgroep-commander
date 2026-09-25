# shellcheck shell=bash
# shellcheck disable=SC2034
# Sourced by install, rollback, doctor, and preserve. Prints nothing.
# Sets SCOPE, CURRENT_KIND, ACTIVATE_ALLOWED, USER_START_ALLOWED, SYSTEM_ACTIVE, USER_ACTIVE.

read_commander_service_scope() {
  local install_root="$1" output line scope_dir
  scope_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  output="$(node "$scope_dir/service-scope.mjs" --install-root="$install_root")" || return 1
  SCOPE=""
  CURRENT_KIND=""
  ACTIVATE_ALLOWED=""
  USER_START_ALLOWED=""
  SYSTEM_ACTIVE=""
  USER_ACTIVE=""
  while IFS= read -r line; do
    case "$line" in
      scope=*) SCOPE="${line#scope=}" ;;
      current_kind=*) CURRENT_KIND="${line#current_kind=}" ;;
      activate_allowed=*) ACTIVATE_ALLOWED="${line#activate_allowed=}" ;;
      user_start_allowed=*) USER_START_ALLOWED="${line#user_start_allowed=}" ;;
      system_active=*) SYSTEM_ACTIVE="${line#system_active=}" ;;
      user_active=*) USER_ACTIVE="${line#user_active=}" ;;
    esac
  done <<< "$output"
  case "$SCOPE" in
    system|user|none|conflict) ;;
    *) echo "service scope probe failed" >&2; return 1 ;;
  esac
  case "$ACTIVATE_ALLOWED" in
    yes|no) ;;
    *) echo "service scope probe failed" >&2; return 1 ;;
  esac
  case "$USER_START_ALLOWED" in
    yes|no) ;;
    *) echo "service scope probe failed" >&2; return 1 ;;
  esac
}
