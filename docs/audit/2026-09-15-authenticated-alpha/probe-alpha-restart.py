"""Probe and restart only the idle dedicated alpha; emit sanitized receipts."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.request

UNIT = 'chefgroep-commander-alpha.service'
ROOT = Path('/var/lib/chefgroep-commander-alpha/workspace')
SOURCE = '2a1f05861e34a6b692ada9803fd4d93a0d207406'
assert os.geteuid() == 0
assert subprocess.check_output(['hostname'], text=True).strip() == 'chef-platform-aws-01'

def call(port, path, bearer=None, data=None):
    headers = {'Accept': 'application/json', 'User-Agent': 'ChefGroep-Alpha-Acceptance/1.0'}
    if data is not None: headers['Content-Type'] = 'application/json'
    if bearer: headers['Authorization'] = 'Bearer ' + bearer
    request = urllib.request.Request(f'http://127.0.0.1:{port}' + path, headers=headers,
                                     data=None if data is None else json.dumps(data).encode())
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return {'status': response.status, 'body': json.loads(response.read(65536))}
    except urllib.error.HTTPError as response:
        return {'status': response.code, 'body': json.loads(response.read(65536))}

def inspect():
    health = call(18794, '/healthz')
    assert health['status'] == 200
    body = health['body']
    assert body['ok'] and body['auth_required'] and body['runtime']['execution_mode'] == 'native'
    assert body['device_id'] == 'dev_e8994d39f9f6e8c1856d7427c64bd2ab'
    assert body['release']['source_sha'] == SOURCE
    assert body['runtime']['runtime']['jobs_running'] == body['runtime']['runtime']['tasks_running'] == 0
    payload = {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}}
    denied = call(18794, '/mcp', data=payload)
    invalid = call(18794, '/mcp', bearer='invalid-access-token-alpha-proof', data=payload)
    assert denied['status'] == invalid['status'] == 401
    metadata = call(18794, '/.well-known/oauth-protected-resource/mcp')
    assert metadata['body']['resource'] == 'https://commander-dev.chefgroep.online/mcp'
    pid = int(subprocess.check_output(['systemctl', 'show', UNIT, '--property=MainPID', '--value'], text=True))
    fields = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
    canary = call(18791, '/healthz')
    assert canary['status'] == 200 and canary['body']['ok']
    socket = subprocess.check_output(['ss', '-ltnp', 'sport = :18791'], text=True)
    pids = sorted(set(int(p) for p in re.findall(r'pid=(\d+)', socket)))
    assert pids
    identities = {str(p): Path(f'/proc/{p}/stat').read_text().rsplit(')', 1)[1].split()[19] for p in pids}
    return {'at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'health': health,
            'metadata': metadata, 'anonymous': denied, 'invalid_access_token': invalid,
            'alpha_identity': {'pid': pid, 'start_ticks': fields[19]},
            'canary_identity': identities, 'canary_release': canary['body']['release'],
            'workspace_commit': (ROOT / '.git/refs/heads/main').read_text().strip(),
            'workspace_readme_sha256': hashlib.sha256((ROOT / 'README.md').read_bytes()).hexdigest(),
            'unit_sha256': hashlib.sha256(Path('/etc/systemd/system/' + UNIT).read_bytes()).hexdigest(),
            'environment_sha256': hashlib.sha256(Path('/etc/chefgroep-commander-alpha/env').read_bytes()).hexdigest()}

before = inspect()
assert before['unit_sha256'] == 'e5817a94780c07321b4da31ca47b595295c2dd099c10b39065291f5a0244f318'
assert before['workspace_commit'] == 'ddd0ac181e89e7d73434e04ee9018356be6e8973'
print(json.dumps({'phase': 'before-restart', 'observation': before}), flush=True)
subprocess.run(['systemctl', 'restart', UNIT], check=True, timeout=20)
for attempt in range(30):
    try:
        after = inspect()
        break
    except (OSError, urllib.error.URLError):
        if attempt == 29: raise
        time.sleep(0.2)
assert before['alpha_identity'] != after['alpha_identity']
for key in ('canary_identity', 'canary_release', 'workspace_commit', 'workspace_readme_sha256', 'unit_sha256', 'environment_sha256'):
    assert before[key] == after[key], key + ' changed unexpectedly'
print(json.dumps({'phase': 'after-restart', 'observation': after, 'result': 'pass',
                  'durable_workspace_preserved': True, 'canary_process_unchanged': True,
                  'positive_user_grant_tested': False, 'live_child_recovery_tested': False}), flush=True)
