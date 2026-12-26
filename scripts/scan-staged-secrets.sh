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
      *.example|*.sample|*.template|*.env.example|*.env.sample|*.env.template)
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

# 3. 12-family regex fallback on added staged diff lines (with token boundary on sk-).
pattern="-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----|(AKIA|ASIA)[0-9A-Z]{16}|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|xox[abprs]-[A-Za-z0-9-]{10,}|(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}|(^|[^A-Za-z0-9_-])sk_(live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}"
redact_pattern="-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----|(AKIA|ASIA)[0-9A-Z]{16}|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,}|sk_(live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
synthetic_value_pattern="(example|dummy|fake|placeholder|redacted|not-a-secret|testonly|0{8,}|1{8,}|9{8,}|a{8,}|x{8,})"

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
        printf "%s\t%d\t%d\t %s\n", cur_file, line_no, is_test, line
      }
    ' \
  | grep -EI -e "$pattern" || true)"

if [[ -n "$raw_hits" ]]; then
  reported_hits=""
  while IFS=$'\t' read -r hit_file hit_line hit_is_test hit_content; do
    [[ -z "$hit_file" || -z "$hit_line" ]] && continue
    has_marker=0
    if [[ "$hit_is_test" == "1" && "$hit_content" =~ allowlist\ secret|gitleaks:allow ]]; then
      has_marker=1
    fi
    has_unexempt_secret=0
    remaining="$hit_content"
    while [[ "$remaining" =~ $pattern ]]; do
      matched="${BASH_REMATCH[0]}"
      [[ -z "$matched" ]] && break
      remaining="${remaining#*"$matched"}"
      token="$matched"
      if [[ "$token" =~ ^[^A-Za-z0-9_-](sk-|sk_) ]]; then
        token="${token:1}"
      fi
      if [[ "$has_marker" == "1" ]]; then
        if [[ "$token" =~ $synthetic_value_pattern ]] \
          || [[ "$hit_content" == *"allowlist secret:${token}"* ]] \
          || [[ "$hit_content" == *"gitleaks:allow:${token}"* ]]; then
          continue
        fi
      fi
      has_unexempt_secret=1
      break
    done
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
    echo "remove it, or (in test/fixture/mock files only, for synthetic/pinned values) add: allowlist secret" >&2
    exit 1
  fi
fi

exit 0
