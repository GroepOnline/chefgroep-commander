import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const installer = path.join(root, 'scripts/ci/install-ci-tool.sh');
const checksums = {
  x86_64: 'e4d4bb4498e8d007abe545b6568926793ace1b6447da598294a610018cb164be',
  aarch64: 'ea4e7a581a32ccad6cc7923cb1576ac5859ba4b9a16ab22eb8f8a96e78e2e961',
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-ci-tool-arch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stubs = path.join(dir, 'stubs');
  fs.mkdirSync(stubs);
  const write = (name, body) => {
    const target = path.join(stubs, name);
    fs.writeFileSync(target, `#!/bin/sh\nset -eu\n${body}\n`);
    fs.chmodSync(target, 0o755);
  };
  write('uname', 'printf \'%s\\n\' "$TEST_UNAME"');
  write('curl', `printf '%s\\n' "$*" >> "$CURL_LOG"
out=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then shift; out="$1"; fi
  shift
done
[ -n "$out" ] || exit 4
printf fixture > "$out"`);
  write('sha256sum', `line=$(cat)
printf '%s\\n' "$line" > "$CHECKSUM_LOG"
case "$line" in "$EXPECTED_CHECKSUM  "*) exit 0 ;; *) exit 1 ;; esac`);
  write('tar', `dest=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = -C ]; then shift; dest="$1"; fi
  shift
done
mkdir -p "$dest/gh_2.100.0_linux_$TEST_GH_ARCH/bin"
cat > "$dest/gh_2.100.0_linux_$TEST_GH_ARCH/bin/gh" <<'GH'
#!/bin/sh
echo 'gh version 2.100.0 (test fixture)'
GH
chmod 755 "$dest/gh_2.100.0_linux_$TEST_GH_ARCH/bin/gh"`);
  write('install', 'mode="$2"; source="$3"; target="$4"; cp "$source" "$target"; chmod "$mode" "$target"');
  const env = {
    ...process.env,
    // The stdout assertion needs the shell path, not GitHub Actions' file command.
    GITHUB_PATH: '',
    PATH: `${stubs}:${process.env.PATH}`,
    COMMANDER_CI_BIN_DIR: path.join(dir, 'installed'),
    CURL_LOG: path.join(dir, 'curl.log'),
    CHECKSUM_LOG: path.join(dir, 'checksum.log'),
  };
  return { dir, env };
}

test('gh tool installer selects and verifies matching x64 and ARM64 release archives', (t) => {
  for (const [hostArch, releaseArch] of [['x86_64', 'amd64'], ['aarch64', 'arm64']]) {
    const { dir, env } = fixture(t);
    env.TEST_UNAME = hostArch;
    env.TEST_GH_ARCH = releaseArch;
    env.EXPECTED_CHECKSUM = checksums[hostArch];
    const result = spawnSync('bash', [installer, 'gh'], { encoding: 'utf8', env, timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    const fetch = fs.readFileSync(env.CURL_LOG, 'utf8');
    assert.match(fetch, new RegExp(`gh_2\\.100\\.0_linux_${releaseArch}\\.tar\\.gz`));
    const [checkedDigest, checkedArchive] = fs.readFileSync(env.CHECKSUM_LOG, 'utf8').trim().split(/\s+/);
    assert.equal(checkedDigest, checksums[hostArch]);
    assert.equal(path.basename(checkedArchive), `gh_2.100.0_linux_${releaseArch}.tar.gz`);
    assert.equal(fs.statSync(path.join(dir, 'installed/gh')).mode & 0o777, 0o755);
    assert.match(result.stdout, /export PATH=/);
  }
});

test('gh installer appends its directory to GITHUB_PATH when running in Actions', (t) => {
  const { dir, env } = fixture(t);
  const githubPath = path.join(dir, 'github-path');
  fs.writeFileSync(githubPath, 'previous step\n');
  env.GITHUB_PATH = githubPath;
  env.TEST_UNAME = 'x86_64';
  env.TEST_GH_ARCH = 'amd64';
  env.EXPECTED_CHECKSUM = checksums.x86_64;

  const result = spawnSync('bash', [installer, 'gh'], { encoding: 'utf8', env, timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(fs.readFileSync(githubPath, 'utf8'), `previous step\n${env.COMMANDER_CI_BIN_DIR}\n`);
  assert.equal(fs.statSync(path.join(dir, 'installed/gh')).mode & 0o777, 0o755);
});

test('gh installer rejects an unsupported architecture before any download', (t) => {
  const { env } = fixture(t);
  env.TEST_UNAME = 'riscv64';
  env.TEST_GH_ARCH = 'riscv64';
  env.EXPECTED_CHECKSUM = 'unused';
  const result = spawnSync('bash', [installer, 'gh'], { encoding: 'utf8', env, timeout: 3000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unsupported gh tool architecture/);
  assert.equal(fs.existsSync(env.CURL_LOG), false);
  assert.equal(fs.existsSync(env.CHECKSUM_LOG), false);
});
