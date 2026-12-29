#!/usr/bin/env bash
# Unified staged secret scanner (shared .githooks kit v1.0.0).
# Blocks sensitive staged filenames, runs `gitleaks protect --staged` when
# installed, and falls back to the 12-family credential regex scanner.
set -euo pipefail
shopt -s nocasematch

if git diff --cached --quiet 2>/dev/null; then
  exit 0
fi

# 1. Block accidental staging of sensitive env/key files (allow *.example/*.sample/*.template).
staged_files="$(git -c core.quotePath=false diff --cached --name-only --no-renames --diff-filter=ACMR)"
if [[ -n "$staged_files" ]]; then
  sensitive_hits=""
  while IFS= read -r file; do
    [[ -z "$file" ]] && continue
    case "$file" in
      *.example|*.sample|*.template)
        continue
        ;;
      .env|.env.*|*/.env|*/.env.*|.dev.vars|*/.dev.vars|secrets.env|*/secrets.env|.cursor/mcp.env|*/.cursor/mcp.env|*.pem|*.key|id_rsa|*/id_rsa|id_ed25519|*/id_ed25519)
        sensitive_hits="${sensitive_hits}${file}"$'\n'
        ;;
    esac
  done <<< "$staged_files"
  if [[ -n "$sensitive_hits" ]]; then
    echo "scan-staged-secrets: blocked sensitive staged file(s):" >&2
    printf '%s' "$sensitive_hits" | sed 's/^/  - /' >&2
    echo "unstage the file(s) before committing" >&2
    exit 1
  fi
fi

# 2. Prefer gitleaks when available.
if command -v gitleaks >/dev/null 2>&1; then
  exec gitleaks protect --staged --redact --no-banner
fi

# 3. Regex fallback on added staged diff lines: 12-family tokens (with token
# boundary on sk-), generic secret assignments, and credentialed URLs.
shopt -u nocasematch

is_allowlisted_token() {
  local is_test="$1"
  local content="$2"
  local tok="$3"
  [[ "$is_test" == "1" ]] || return 1
  local prev_nocase=0
  shopt -q nocasematch && prev_nocase=1
  shopt -u nocasematch
  local padded="${content} "
  local matched=1
  if [[ "$padded" == *"allowlist secret:${tok}"[[:space:]]* ]] \
    || [[ "$padded" == *"gitleaks:allow:${tok}"[[:space:]]* ]]; then
    matched=0
  fi
  if (( prev_nocase == 1 )); then
    shopt -s nocasematch
  fi
  return "$matched"
}

is_placeholder_value() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  [[ -z "$v" ]] && return 0

  local first_char="${v:0:1}"
  if (( ${#v} >= 8 )) && [[ -z "${v//"$first_char"/}" ]]; then
    return 0
  fi

  local prev_nocase=0
  shopt -q nocasematch && prev_nocase=1
  shopt -s nocasematch
  local placeholder_re='^(<[^>]+>|\$\{[^}]+\}|\$[A-Z0-9_]+|%(s|d)|x{4,}|0{4,}|1{4,}|a{4,}|replace[-_]?me|change[-_]?me|not[-_]?a[-_]?secret|(your|example|sample|dummy|fake|placeholder|redacted|test)([-_](api|key|token|secret|value|pass|password|passwd|credential|placeholder|example|sample|dummy|fake|test|here|me))*)$'
  local matched=1
  if [[ "$v" =~ $placeholder_re ]]; then
    matched=0
  fi
  if (( prev_nocase == 0 )); then
    shopt -u nocasematch
  fi
  return "$matched"
}

is_loopback_host() {
  local hp="$1"
  local host="$hp"
  if [[ "$host" =~ ^(\[[0-9A-Fa-f:]+\])(:[0-9]+)?$ ]]; then
    host="${BASH_REMATCH[1]}"
  elif [[ "$host" =~ ^([^:]+)(:[0-9]+)?$ ]]; then
    host="${BASH_REMATCH[1]}"
  fi
  local prev_nocase=0
  shopt -q nocasematch && prev_nocase=1
  shopt -s nocasematch
  local matched=1
  if [[ "$host" == "localhost" || "$host" == "127.0.0.1" || "$host" == "[::1]" ]]; then
    matched=0
  fi
  if (( prev_nocase == 0 )); then
    shopt -u nocasematch
  fi
  return "$matched"
}

pattern="-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----|(AKIA|ASIA)[0-9A-Z]{16}|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|xox[abprs]-[A-Za-z0-9-]{10,}|(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}|(^|[^A-Za-z0-9_-])sk_(live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}"
redact_pattern="-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----|(AKIA|ASIA)[0-9A-Z]{16}|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,}|sk_(live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
env_assign_grep_pattern=$'\t ''[[:space:]]*([Ee][Xx][Pp][Oo][Rr][Tt][[:space:]]+)?([A-Za-z][A-Za-z0-9_]*_)?([Ss][Ee][Cc][Rr][Ee][Tt]|[Tt][Oo][Kk][Ee][Nn]|[Aa][Pp][Ii]_[Kk][Ee][Yy]|[Aa][Cc][Cc][Ee][Ss][Ss]_[Kk][Ee][Yy]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]|[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]|[Pp][Aa][Ss][Ss][Ww][Dd]|[Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll])(_[A-Za-z0-9_]+)?[[:space:]]*='
env_assign_pattern='^[[:space:]]*(export[[:space:]]+)?([A-Za-z][A-Za-z0-9_]*_)?(SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|PASSWORD|PASSWD|CREDENTIAL)(_[A-Za-z0-9_]+)?[[:space:]]*=[[:space:]]*("([^"]{16,})"|'\''([^'\'']{16,})'\''|([^[:space:]'\''"#][^[:space:]'\''"]{15,}))[[:space:]]*(#.*)?$'
cred_url_grep_pattern='://[^/[:space:]:@]+:[^[:space:]@]{4,}@[^[:space:]/?#'\''"<>`]+'
cred_url_pattern='(^|[^A-Za-z0-9_])(https?|postgres(ql)?|mysql|mongodb([+]srv)?|redis|rediss|amqp|amqps)://[^/[:space:]:@]+:([^[:space:]@]{4,})@([^[:space:]/?#'\''"<>`]+)'

diff_out="$(git -c core.quotePath=false diff --cached --no-color --no-renames -U0)"
raw_hits="$(printf '%s\n' "$diff_out" \
  | awk '
      function is_test_path(p) {
        return (p ~ /(^|\/)(tests|__tests__|fixtures|mocks)\// || p ~ /\.test\.[^\/]+$/ || p ~ /\.spec\.[^\/]+$/ || p ~ /(^|\/)test_[^\/]+$/)
      }
      /^diff --git / { in_hunk = 0; cur_file = ""; cur_line = 0; is_test = 0; next }
      !in_hunk && /^\+\+\+ b\// { cur_file = substr($0, 7); is_test = is_test_path(cur_file); next }
      /^@@ / {
        in_hunk = 1
        hunk = $0
        sub(/^@@ [^ ]+ \+/, "", hunk)
        sub(/[, ].*$/, "", hunk)
        cur_line = hunk + 0
        next
      }
      in_hunk && /^ / { cur_line++; next }
      in_hunk && /^\+/ {
        line_no = cur_line
        cur_line++
        line = substr($0, 2)
        sub(/\r$/, "", line)
        printf "%s\t%d\t%d\t %s\n", cur_file, line_no, is_test, line
      }
    ' \
  | grep -EI -e "$pattern" -e "$env_assign_grep_pattern" -e "$cred_url_grep_pattern" || true)"

if [[ -n "$raw_hits" ]]; then
  reported_hits=""
  while IFS=$'\t' read -r hit_file hit_line hit_is_test hit_content; do
    [[ -z "$hit_file" || -z "$hit_line" ]] && continue
    has_unexempt_secret=0
    remaining="$hit_content"
    offset=0
    while [[ "$remaining" =~ $pattern ]]; do
      matched="${BASH_REMATCH[0]}"
      [[ -z "$matched" ]] && break
      before="${remaining%%"$matched"*}"
      match_start=$((offset + ${#before}))
      offset=$((match_start + ${#matched}))
      remaining="${hit_content:offset}"
      token="$matched"
      if [[ "$token" =~ ^[^A-Za-z0-9_-](sk-|sk_) ]]; then
        token="${token:1}"
      elif [[ "$token" == sk-* || "$token" == sk_* ]] && (( match_start > 0 )); then
        prev_char="${hit_content:match_start-1:1}"
        if [[ "$prev_char" =~ ^[A-Za-z0-9_-]$ ]]; then
          continue
        fi
      fi
      if is_allowlisted_token "$hit_is_test" "$hit_content" "$token"; then
        continue
      fi
      has_unexempt_secret=1
      break
    done
    if [[ "$has_unexempt_secret" != "1" ]]; then
      shopt -s nocasematch
      if [[ "$hit_content" =~ $env_assign_pattern ]]; then
        env_val="${BASH_REMATCH[6]:-${BASH_REMATCH[7]:-${BASH_REMATCH[8]:-}}}"
        shopt -u nocasematch
        if [[ -n "$env_val" ]] \
          && ! is_placeholder_value "$env_val" \
          && ! is_allowlisted_token "$hit_is_test" "$hit_content" "$env_val"; then
          has_unexempt_secret=1
        fi
      else
        shopt -u nocasematch
      fi
    fi
    if [[ "$has_unexempt_secret" != "1" ]]; then
      shopt -s nocasematch
      remaining_url="$hit_content"
      url_offset=0
      while [[ "$remaining_url" =~ $cred_url_pattern ]]; do
        url_match="${BASH_REMATCH[0]}"
        url_prefix="${BASH_REMATCH[1]}"
        url_pass="${BASH_REMATCH[5]}"
        url_host="${BASH_REMATCH[6]}"
        [[ -z "$url_match" ]] && break
        url_before="${remaining_url%%"$url_match"*}"
        url_start=$((url_offset + ${#url_before}))
        url_offset=$((url_start + ${#url_match}))
        remaining_url="${hit_content:url_offset}"
        url_token="$url_match"
        if [[ -n "$url_prefix" ]]; then
          url_token="${url_token:1}"
        elif (( url_start > 0 )); then
          url_prev="${hit_content:url_start-1:1}"
          if [[ "$url_prev" =~ ^[A-Za-z0-9_]$ ]]; then
            continue
          fi
        fi
        if is_placeholder_value "$url_pass" || is_loopback_host "$url_host"; then
          continue
        fi
        if is_allowlisted_token "$hit_is_test" "$hit_content" "$url_pass" \
          || is_allowlisted_token "$hit_is_test" "$hit_content" "$url_token"; then
          continue
        fi
        has_unexempt_secret=1
        break
      done
      shopt -u nocasematch
    fi
    if [[ "$has_unexempt_secret" != "1" ]]; then
      continue
    fi
    while [[ "$hit_file" =~ $redact_pattern && -n "${BASH_REMATCH[0]}" ]]; do
      hit_file="${hit_file//"${BASH_REMATCH[0]}"/[REDACTED]}"
    done
    reported_hits="${reported_hits}  ${hit_file}:${hit_line}"$'\n'
  done <<< "$raw_hits"
  if [[ -n "$reported_hits" ]]; then
    echo "possible secret in staged changes (file:line):" >&2
    printf '%s' "$reported_hits" >&2
    echo "remove it, or (in test/fixture/mock files only) pin the value with: allowlist secret:<token> or gitleaks:allow:<token>" >&2
    exit 1
  fi
fi

exit 0
