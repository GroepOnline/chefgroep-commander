#!/usr/bin/env bash
# Staged secret scanner for pre-commit.
# Blocks sensitive staged filenames, runs `gitleaks protect --staged --redact --no-banner`
# when installed, and falls back to a redacted 12-family credential regex scan on staged diffs.
set -euo pipefail

if git diff --cached --quiet 2>/dev/null; then
  exit 0
fi

# 1. Block accidental staging of sensitive env/key files (allow .env.example/.sample/.template only,
#    which are still scanned for real credentials below).
staged_files="$(git -c core.quotePath=false diff --cached --name-only --no-renames --diff-filter=ACMR)"
if [[ -n "$staged_files" ]]; then
  sensitive_hits=""
  while IFS= read -r file; do
    [[ -z "$file" ]] && continue
    case "$file" in
      .env.example|*/.env.example|.env.sample|*/.env.sample|.env.template|*/.env.template)
        continue
        ;;
      .env|.env.*|*/.env|*/.env.*|.dev.vars|*/.dev.vars|secrets.env|*/secrets.env|.cursor/mcp.env|*/.cursor/mcp.env|*.pem|*.key|id_rsa|*/id_rsa|id_ed25519|*/id_ed25519)
        sensitive_hits="${sensitive_hits}${file}"$'\n'
        ;;
    esac
  done <<< "$staged_files"
  if [[ -n "$sensitive_hits" ]]; then
    echo "scan-staged-secrets: blocked sensitive staged file(s):" >&2
    printf '%s' "$sensitive_hits" | sed 's/.*/  - [sensitive path redacted]/' >&2
    echo "unstage the file(s) before committing" >&2
    exit 1
  fi
fi

# 2. Prefer gitleaks when available.
if command -v gitleaks >/dev/null 2>&1; then
  exec gitleaks protect --staged --redact --no-banner
fi

# 3. 12-family credential regex + credentialed DB/broker URL fallback on added staged diff lines.
pattern="-----BEGIN (RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----|(AKIA|ASIA)[0-9A-Z]{16}|tskey-(api|auth|oauth|client|secret)-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|xox[abprs]-[A-Za-z0-9-]{10,}|(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}|(^|[^A-Za-z0-9_-])sk_(live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}"

diff_out="$(git -c core.quotePath=false diff --cached --no-color --no-renames -U0)"
added_lines="$(printf '%s\n' "$diff_out" \
  | awk '
      function is_test_path(p) {
        return (p ~ /(^|\/)(tests|__tests__|fixtures|mocks)\// || p ~ /\.test\.[^\/]+$/ || p ~ /\.spec\.[^\/]+$/ || p ~ /(^|\/)test_[^\/]+$/)
      }
      function is_env_template(p) {
        return (p ~ /(^|\/)\.env\.(example|sample|template)$/)
      }
      function is_placeholder(v, lv) {
        gsub(/^[[:space:]]+|[[:space:]]+$/, "", v)
        gsub(/^["'\'']|["'\'']$/, "", v)
        if (v == "") return 1
        if (v ~ /^<[^<>]+>$/ || v ~ /^\$\{[A-Za-z0-9_.-]+\}$/) return 1
        lv = tolower(v)
        return (lv ~ /^(changeme|placeholder|example|your_[a-z0-9_]+|replace_me|todo|xxx+|dummy|redacted|none|null)$/)
      }
      function has_real_db_url(rest, cred) {
        while (match(rest, /(postgres|postgresql|mysql|mariadb|mongodb(\+srv)?|redis|rediss|amqp|amqps):\/\/[^[:space:]\/:@]+:[^[:space:]@]+@/)) {
          cred = substr(rest, RSTART, RLENGTH)
          sub(/^[^:]+:\/\/[^:\/@]+:/, "", cred)
          sub(/@$/, "", cred)
          if (!is_placeholder(cred)) return 1
          rest = substr(rest, RSTART + RLENGTH)
        }
        return 0
      }
      function has_real_http_url(rest, cred) {
        while (match(rest, /https?:\/\/[^[:space:]\/:@]+:[^[:space:]@]+@/)) {
          cred = substr(rest, RSTART, RLENGTH)
          sub(/^[^:]+:\/\/[^:\/@]+:/, "", cred)
          sub(/@$/, "", cred)
          if (!is_placeholder(cred)) return 1
          rest = substr(rest, RSTART + RLENGTH)
        }
        return 0
      }
      /^diff --git / { in_hunk = 0; cur_file = ""; is_test = 0; is_env_tpl = 0; next }
      !in_hunk && /^\+\+\+ b\// {
        cur_file = substr($0, 7)
        is_test = is_test_path(cur_file)
        is_env_tpl = is_env_template(cur_file)
        next
      }
      /^@@ / { in_hunk = 1; next }
      in_hunk && /^\+/ {
        line = substr($0, 2)
        if (is_test && line ~ /gitleaks:allow/) next
        if (has_real_db_url(line)) {
          print "ENV_CRED:" cur_file ": " line
          next
        }
        if (is_env_tpl && line ~ /^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]*=/) {
          eq = index(line, "=")
          key = toupper(substr(line, 1, eq - 1))
          gsub(/^[[:space:]]+|[[:space:]]+$/, "", key)
          val = substr(line, eq + 1)
          if (key ~ /(^|_)(PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|PRIVATE_KEY|AUTHORIZATION|AUTH_KEY|CLIENT_SECRET|DB_PASS|SECRET_KEY)$/ && !is_placeholder(val)) {
            print "ENV_CRED:" cur_file ": " line
            next
          }
          if (has_real_http_url(val)) {
            print "ENV_CRED:" cur_file ": " line
            next
          }
        }
        print cur_file ": " line
      }
    ')"

hits="$(printf '%s\n' "$added_lines" | grep -nEI -e "^ENV_CRED:|$pattern" || true)"

if [[ -n "$hits" ]]; then
  echo "possible secret in staged changes (masked):" >&2
  printf '%s\n' "$hits" | sed -E \
    -e 's/^([0-9]+:)ENV_CRED:/\1/' \
    -e 's|(://[^[:space:]/@:]+:)[^[:space:]@]+@|\1<redacted>@|g' \
    -e 's|(=[[:space:]]*)[^[:space:]].*|\1<redacted>|' \
    -e 's|([A-Za-z0-9_+/=-]{4})[A-Za-z0-9_+/=-]{6,}|\1<redacted>|g' >&2
  echo "remove it, or (in test/fixture/mock files only) add the literal marker: gitleaks:allow" >&2
  exit 1
fi

exit 0
