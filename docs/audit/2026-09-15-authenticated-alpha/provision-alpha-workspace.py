"""Create a disposable demonstration repository only in the empty alpha workspace."""
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import urllib.request

ROOT = Path('/var/lib/chefgroep-commander-alpha/workspace')
assert os.geteuid() == 0
assert subprocess.check_output(['hostname'], text=True).strip() == 'chef-platform-aws-01'
with urllib.request.urlopen('http://127.0.0.1:18794/healthz', timeout=5) as response:
    health = json.load(response)
assert health['auth_required'] and health['device_id'] == 'dev_e8994d39f9f6e8c1856d7427c64bd2ab'
assert health['release']['source_sha'] == '2a1f05861e34a6b692ada9803fd4d93a0d207406'
assert health['runtime']['runtime']['jobs_running'] == health['runtime']['runtime']['tasks_running'] == 0
info = ROOT.lstat()
assert stat.S_ISDIR(info.st_mode) and not ROOT.is_symlink()
assert list(ROOT.iterdir()) == [], 'only a fresh empty alpha workspace may be initialized'
environment = {'PATH': '/usr/bin:/bin', 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
               'GIT_AUTHOR_NAME': 'Commander Alpha', 'GIT_AUTHOR_EMAIL': 'alpha@example.invalid',
               'GIT_COMMITTER_NAME': 'Commander Alpha', 'GIT_COMMITTER_EMAIL': 'alpha@example.invalid'}
def git(*args):
    return subprocess.check_output(['git', '-c', 'safe.directory=' + str(ROOT.resolve()), '-C', str(ROOT), *args],
                                   env=environment, stderr=subprocess.DEVNULL, text=True).strip()
git('init', '--initial-branch=main')
readme = ROOT / 'README.md'
readme.write_text('# Commander alpha workspace\n\nThis isolated repository is for bounded operator acceptance tests.\nIt contains no production data or credentials.\n\nConfiguration, repository files and completed-job evidence must survive service restarts.\nLive native child processes still follow the supervisor recovery contract.\n')
git('add', '--', 'README.md')
git('commit', '-m', 'Initialize isolated alpha acceptance workspace')
commit = git('rev-parse', 'HEAD')
for item in ROOT.rglob('*'):
    assert not item.is_symlink(), 'unexpected fixture symlink'
    os.chown(item, info.st_uid, info.st_gid)
print(json.dumps({'schema': 'commander-alpha-workspace/v1', 'root': str(ROOT), 'commit': commit,
                  'readme_sha256': hashlib.sha256(readme.read_bytes()).hexdigest(),
                  'initially_empty': True, 'production_data': False, 'owner_matches_state_directory': True}, indent=2))
