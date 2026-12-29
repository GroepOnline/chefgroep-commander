#!/usr/bin/env bash
# Conventional commit message validator (shared .githooks kit v1.1.0).
set -euo pipefail

usage() {
  echo "check-conventional-commit: usage: $0 <commit-msg-file> | --subject <text>" >&2
}

mode="file"
if [[ "${1:-}" == "--subject" ]]; then
  if [[ "$#" -ne 2 ]]; then
    usage
    exit 2
  fi
  mode="subject"
  subject="$(printf '%s\n' "$2" | head -n 1 | sed -e 's/[[:space:]]*$//' || true)"
else
  msg_file="${1:-}"
  if [[ -z "$msg_file" || ! -f "$msg_file" ]]; then
    usage
    exit 2
  fi
  subject="$(grep -vE '^[[:space:]]*(#|$)' "$msg_file" | head -n 1 | sed -e 's/[[:space:]]*$//' || true)"
fi

if [[ "$mode" == "file" ]]; then
  case "$subject" in
    "fixup! "*|"squash! "*|"amend! "*)
      exit 0
      ;;
  esac
fi

if printf '%s' "$subject" | grep -qE '^(Merge (branch|pull request|remote-tracking branch|tag) |Revert ")'; then
  exit 0
fi

types="build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test|security|a11y"
scope_pattern="([a-z0-9._/-]+|1GR-[0-9]+)(,([a-z0-9._/-]+|1GR-[0-9]+))*"
if ! printf '%s' "$subject" | grep -qE "^(${types})(\(${scope_pattern}\))?!?: .+"; then
  cat >&2 <<'MSG'
conventional commit required: <type>(<scope>)!: <subject>
  scope: lowercase ([a-z0-9._/-]+), Linear ticket (1GR-<digits>), or comma-separated list
MSG
  printf '  types: %s\n  got:   %s\n' "$types" "$subject" >&2
  exit 1
fi

if [[ "${#subject}" -gt 100 ]]; then
  echo "check-conventional-commit: warning: subject is ${#subject} chars (soft limit 100)" >&2
fi

exit 0
