#!/usr/bin/env bash
set -euo pipefail

APPLY=0
OFF=0
COMMANDER_PORT=18791
HTTPS_PORT=8444

usage() {
  cat <<'EOF' >&2
usage: deploy/linux/tailscale-serve.sh [--apply] [--off] [--commander-port=N] [--https-port=N]

Configures Tailscale Serve only. It never enables Funnel. Default is dry-run.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --off) OFF=1 ;;
    --commander-port=*) COMMANDER_PORT="${1#*=}" ;;
    --https-port=*) HTTPS_PORT="${1#*=}" ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
  shift
done

for value in "$COMMANDER_PORT" "$HTTPS_PORT"; do
  [[ "$value" =~ ^[0-9]+$ ]] && (( value >= 1 && value <= 65535 )) || {
    echo "invalid port: $value" >&2
    exit 2
  }
done

TARGET="http://127.0.0.1:$COMMANDER_PORT"
printf 'mode=tailscale-serve-tailnet-only\ncommander_port=%s\nhttps_port=%s\ntarget=%s\napply=%s\n' \
  "$COMMANDER_PORT" "$HTTPS_PORT" "$TARGET" "$APPLY"

if (( APPLY == 0 )); then
  echo 'dry-run only; pass --apply to change Tailscale Serve'
  exit 0
fi

command -v tailscale >/dev/null 2>&1 || { echo 'tailscale CLI missing' >&2; exit 1; }
HEALTH="$(curl --silent --show-error --max-time 2 "$TARGET/healthz")" || {
  echo 'commander health endpoint unreachable' >&2
  exit 1
}
printf '%s' "$HEALTH" | node -e '
let d=""; process.stdin.on("data",c=>d+=c); process.stdin.on("end",()=>{
  let j; try { j=JSON.parse(d); } catch { console.error("health JSON invalid"); process.exit(1); }
  if (j.ok!==true) { console.error("commander runtime not ready:", j.status||"unknown"); process.exit(1); }
});'

if (( OFF == 1 )); then
  tailscale serve --https="$HTTPS_PORT" off
  echo 'tailscale_serve=off'
  exit 0
fi

tailscale serve --bg --yes --https="$HTTPS_PORT" "$TARGET"

dns_name="$(tailscale status --json | node -e '
let d=""; process.stdin.on("data",c=>d+=c); process.stdin.on("end",()=>{
 const j=JSON.parse(d); const n=(j.Self&&j.Self.DNSName||"").replace(/\.$/,""); process.stdout.write(n);
});')"
[[ -n "$dns_name" ]] || { echo 'cannot determine Tailscale DNS name' >&2; exit 1; }
printf 'tailscale_serve=https://%s:%s\n' "$dns_name" "$HTTPS_PORT"
echo 'funnel=disabled'
