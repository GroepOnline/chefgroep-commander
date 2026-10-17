#!/usr/bin/env bash
# Reproducible, bounded Daytona acceptance, never an implicit permission grant.
set -euo pipefail
mode="${1:-verify}"
name="${DAYTONA_CUA_NAME:-chef-cua-proof-20261017}"
here="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
command -v daytona >/dev/null || { echo "Daytona CLI is required" >&2; exit 2; }
case "$mode" in provision|verify|accept) ;; *) echo "Usage: $0 provision|verify|accept" >&2; exit 2;; esac
profile_file="$(mktemp "${TMPDIR:-/tmp}/chefgroep-daytona-profile.XXXXXXXX")"
trap 'rm -f "$profile_file"' EXIT
# Fail closed if the requested profile is not the exact ChefGroep organization.
daytona organization use ChefGroep >/dev/null
if ! daytona info "$name" -f json >"$profile_file" 2>/dev/null; then
  [ "$mode" = provision ] || { echo "BLOCKED_SANDBOX_NOT_FOUND" >&2; exit 4; }
  if ! python3 - "$name" <<'PY'
import json
import subprocess
import sys

name = sys.argv[1]
command = ['daytona', 'list', '-f', 'json', '--limit', '100']
cursor = None
while True:
    page_command = command if cursor is None else command + ['--cursor', cursor]
    try:
        result = subprocess.run(page_command, capture_output=True, check=False, text=True)
    except OSError:
        print('BLOCKED_SANDBOX_ABSENCE_UNVERIFIED', file=sys.stderr)
        sys.exit(2)
    if result.returncode != 0:
        print('BLOCKED_SANDBOX_ABSENCE_UNVERIFIED', file=sys.stderr)
        sys.exit(2)
    try:
        page = json.loads(result.stdout)
    except json.JSONDecodeError:
        print('BLOCKED_SANDBOX_ABSENCE_UNVERIFIED', file=sys.stderr)
        sys.exit(2)
    if not isinstance(page, dict) or not isinstance(page.get('items'), list):
        print('BLOCKED_SANDBOX_ABSENCE_UNVERIFIED', file=sys.stderr)
        sys.exit(2)
    if any(isinstance(item, dict) and item.get('name') == name for item in page['items']):
        print('BLOCKED_SANDBOX_INFO_FAILED_FOR_EXISTING_NAME', file=sys.stderr)
        sys.exit(2)
    cursor = page.get('nextCursor')
    if cursor in (None, ''):
        break
    if not isinstance(cursor, str):
        print('BLOCKED_SANDBOX_ABSENCE_UNVERIFIED', file=sys.stderr)
        sys.exit(2)
PY
  then
    echo "Provision refused: sandbox absence could not be verified" >&2
    exit 5
  fi
  (cd "$here"; daytona create --name "$name" -f ./Dockerfile -c ./ \
    --cpu 2 --memory 4 --disk 10 --ttl 45 --auto-stop 30 --auto-delete 30 \
    --target eu --label owner=chefgroep-commander --label role=cua-acceptance)
  daytona info "$name" -f json >"$profile_file"
fi
python3 - "$profile_file" <<'PY'
import datetime
import json
import sys

x = json.load(open(sys.argv[1]))
assert x['organizationId']=='bb665eb6-91e4-4d31-8e27-e4d6199d07ea', 'wrong organization'
assert x.get('public') is False, 'public sandbox denied'
assert x.get('sandboxClass')=='container', 'expected docker container'
assert (x['cpu'],x['memory'],x['disk'])==(2,4,10), 'resource mismatch (memory in CLI is GB)'
assert x.get('target')=='eu', 'wrong region'
assert x['labels'].get('owner')=='chefgroep-commander'
assert x.get('autoDeleteInterval')==30 and x.get('autoStopInterval')==30
assert x.get('autoDestroyAt'), 'wall-clock TTL not enforced'
expiry=datetime.datetime.fromisoformat(x['autoDestroyAt'].replace('Z','+00:00'))
creation=datetime.datetime.fromisoformat(x['createdAt'].replace('Z','+00:00'))
assert 0<(expiry-creation).total_seconds()<=45*60+5, 'TTL exceeds 45 minutes'
assert expiry>datetime.datetime.now(datetime.timezone.utc), 'sandbox has expired'
print('DAYTONA_PROFILE_VERIFIED',{'id':x['id'],'snapshot':x['buildInfo']['snapshotRef'],'destroy_at':x['autoDestroyAt'],'cpu':x['cpu'],'ram_gb':x['memory'],'disk_gb':x['disk'],'private':not x['public']})
PY
if [ "$mode" = accept ]; then
  daytona exec "$name" -- bash /usr/local/bin/chefgroep-cua-smoke
  payload="$(base64 -w0 "$here/acceptance.mjs")"
  daytona exec "$name" -- bash -lc "echo $payload | base64 -d >/tmp/chefgroep-cua-acceptance.mjs; node /tmp/chefgroep-cua-acceptance.mjs"
  daytona info "$name" -f json >"$profile_file"
  python3 - "$profile_file" <<'PY'
import json
import sys

x = json.load(open(sys.argv[1]))
assert x.get('public') is False and x.get('autoDestroyAt')
print('DAYTONA_POSTCONDITION_VERIFIED',x['id'],x['autoDestroyAt'])
PY
fi
