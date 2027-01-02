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
  write(
    'curl',
    `printf '%s\\n' "$*" >> "$CURL_LOG"
out=''
via_api=0
is_jq=0
case "$*" in *https://api.github.com/repos/*/releases/assets/*) via_api=1 ;; esac
case "$*" in *jq-linux-*) is_jq=1 ;; esac
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then shift; out="$1"; fi
  shift
done
[ -n "$out" ] || exit 4
if [ "\${FAIL_PRIMARY:-0}" = 1 ] && [ "$via_api" = 0 ]; then
  printf partial > "$out"
  exit 22
fi
if [ "\${FAIL_FALLBACK:-0}" = 1 ] && [ "$via_api" = 1 ]; then exit 22; fi
if [ "$is_jq" = 1 ]; then
  printf '#!/bin/sh\\necho jq-1.7.1\\n' > "$out"
else
  printf fixture > "$out"
fi`
  );
  write(
    'sha256sum',
    `line=$(cat)
printf '%s\\n' "$line" > "$CHECKSUM_LOG"
if [ "\${FAIL_CHECKSUM:-0}" = 1 ]; then exit 1; fi
case "$line" in "$EXPECTED_CHECKSUM  "*) exit 0 ;; *) exit 1 ;; esac`
  );
  write(
    'tar',
    `printf 'extract\\n' >> "$TAR_LOG"
dest=''
while [ "$#" -gt 0 ]; do
  if [ "$1" = -C ]; then shift; dest="$1"; fi
  shift
done
mkdir -p "$dest/gh_2.100.0_linux_$TEST_GH_ARCH/bin"
cat > "$dest/gh_2.100.0_linux_$TEST_GH_ARCH/bin/gh" <<'GH'
#!/bin/sh
echo 'gh version 2.100.0 (test fixture)'
GH
chmod 755 "$dest/gh_2.100.0_linux_$TEST_GH_ARCH/bin/gh"
printf '#!/bin/sh\\necho 1.7.12\\n' > "$dest/actionlint"
printf '#!/bin/sh\\necho "zizmor 1.33.1"\\n' > "$dest/zizmor"
printf '#!/bin/sh\\necho 8.24.2\\n' > "$dest/gitleaks"
printf '#!/bin/sh\\necho 0.22.1\\n' > "$dest/crane"
for target in x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu; do
  mkdir -p "$dest/cargo-audit-$target-v0.23.0"
  printf '#!/bin/sh\\necho "cargo-audit 0.23.0"\\n' > "$dest/cargo-audit-$target-v0.23.0/cargo-audit"
  chmod 755 "$dest/cargo-audit-$target-v0.23.0/cargo-audit"
done`
  );
  write(
    'install',
    'mode="$2"; source="$3"; target="$4"; cp "$source" "$target"; chmod "$mode" "$target"'
  );
  const env = {
    ...process.env,
    // The stdout assertion needs the shell path, not GitHub Actions' file command.
    GITHUB_PATH: '',
    PATH: `${stubs}:${process.env.PATH}`,
    COMMANDER_CI_BIN_DIR: path.join(dir, 'installed'),
    CURL_LOG: path.join(dir, 'curl.log'),
    CHECKSUM_LOG: path.join(dir, 'checksum.log'),
    TAR_LOG: path.join(dir, 'tar.log'),
  };
  return { dir, env };
}

test('gh tool installer selects and verifies matching x64 and ARM64 release archives', (t) => {
  for (const [hostArch, releaseArch] of [
    ['x86_64', 'amd64'],
    ['aarch64', 'arm64'],
  ]) {
    const { dir, env } = fixture(t);
    env.TEST_UNAME = hostArch;
    env.TEST_GH_ARCH = releaseArch;
    env.EXPECTED_CHECKSUM = checksums[hostArch];
    const result = spawnSync('bash', [installer, 'gh'], { encoding: 'utf8', env, timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    const fetch = fs.readFileSync(env.CURL_LOG, 'utf8');
    assert.equal(fetch.trim().split('\n').length, 1, 'a successful download needs no fallback');
    assert.match(fetch, new RegExp(`gh_2\\.100\\.0_linux_${releaseArch}\\.tar\\.gz`));
    const [checkedDigest, checkedArchive] = fs
      .readFileSync(env.CHECKSUM_LOG, 'utf8')
      .trim()
      .split(/\s+/);
    assert.equal(checkedDigest, checksums[hostArch]);
    assert.equal(path.basename(checkedArchive), `gh_2.100.0_linux_${releaseArch}.tar.gz`);
    assert.equal(fs.statSync(path.join(dir, 'installed/gh')).mode & 0o777, 0o755);
    assert.match(result.stdout, /export PATH=/);
  }
});

test('pinned GitHub assets use their official API fallback after a transport failure', (t) => {
  const cases = [
    ['gh', 'x86_64', 'amd64', checksums.x86_64, 'cli/cli', '542974264'],
    ['gh', 'aarch64', 'arm64', checksums.aarch64, 'cli/cli', '542974279'],
    [
      'actionlint',
      'x86_64',
      'amd64',
      '8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8',
      'rhysd/actionlint',
      '384924896',
    ],
    [
      'actionlint',
      'aarch64',
      'arm64',
      '325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6',
      'rhysd/actionlint',
      '384924897',
    ],
    [
      'zizmor',
      'x86_64',
      'amd64',
      '3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43',
      'zizmorcore/zizmor',
      '780655958',
    ],
    [
      'zizmor',
      'aarch64',
      'arm64',
      'aa487c792a7cbbe86e4f8dccd3b66de33b3b51813c090aaa0842d7ea08a3fc35',
      'zizmorcore/zizmor',
      '780655950',
    ],
    [
      'gitleaks',
      'x86_64',
      'amd64',
      'fa0500f6b7e41d28791ebc680f5dd9899cd42b58629218a5f041efa899151a8e',
      'gitleaks/gitleaks',
      '239806983',
    ],
    [
      'cargo-audit',
      'x86_64',
      'amd64',
      'b77993532b253fcbf550996d7716465ec3d734d4e74e7f87bfb65a19add0fb59',
      'rustsec/rustsec',
      '731640338',
    ],
    [
      'cargo-audit',
      'aarch64',
      'arm64',
      '00eff3158429b9629abe8748e971f29f99ee53d4cff54a25072cbb15167bdda8',
      'rustsec/rustsec',
      '731640864',
    ],
    [
      'crane',
      'x86_64',
      'x86_64',
      '0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0',
      'google/go-containerregistry',
      '543544389',
    ],
    [
      'crane',
      'aarch64',
      'arm64',
      '898c0cff975f898a33e8c4580bdafb0e7c02c7faa33374e946762f97c4ab7110',
      'google/go-containerregistry',
      '543544372',
    ],
  ];
  for (const [tool, hostArch, releaseArch, checksum, repo, asset] of cases) {
    const { dir, env } = fixture(t);
    Object.assign(env, {
      TEST_UNAME: hostArch,
      TEST_GH_ARCH: releaseArch,
      EXPECTED_CHECKSUM: checksum,
      FAIL_PRIMARY: '1',
    });
    const result = spawnSync('bash', [installer, tool], { encoding: 'utf8', env, timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    const calls = fs.readFileSync(env.CURL_LOG, 'utf8').trim().split('\n');
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes(`https://github.com/${repo}/releases/download/`));
    assert.ok(calls[1].includes(`https://api.github.com/repos/${repo}/releases/assets/${asset}`));
    assert.ok(calls[1].includes('Accept: application/octet-stream'));
    for (const call of calls) assert.match(call, /--retry-max-time 180/);
    assert.equal(fs.readFileSync(env.CHECKSUM_LOG, 'utf8').split('  ')[0], checksum);
    assert.equal(fs.statSync(path.join(dir, 'installed', tool)).mode & 0o777, 0o755);
  }
});

test('checksum failure on either download route cannot trigger another route or extraction', (t) => {
  for (const failPrimary of ['0', '1']) {
    const { dir, env } = fixture(t);
    Object.assign(env, {
      TEST_UNAME: 'x86_64',
      TEST_GH_ARCH: 'amd64',
      EXPECTED_CHECKSUM: checksums.x86_64,
      FAIL_PRIMARY: failPrimary,
      FAIL_CHECKSUM: '1',
    });
    const result = spawnSync('bash', [installer, 'gh'], { encoding: 'utf8', env, timeout: 5000 });
    assert.notEqual(result.status, 0);
    const calls = fs.readFileSync(env.CURL_LOG, 'utf8').trim().split('\n');
    assert.equal(calls.length, failPrimary === '1' ? 2 : 1);
    assert.equal(fs.existsSync(env.CHECKSUM_LOG), true);
    assert.equal(fs.existsSync(env.TAR_LOG), false);
    assert.equal(fs.existsSync(path.join(dir, 'installed/gh')), false);
  }
});

test('failure of both download routes stops before checksum verification or extraction', (t) => {
  const { dir, env } = fixture(t);
  Object.assign(env, {
    TEST_UNAME: 'x86_64',
    TEST_GH_ARCH: 'amd64',
    EXPECTED_CHECKSUM: checksums.x86_64,
    FAIL_PRIMARY: '1',
    FAIL_FALLBACK: '1',
  });
  const result = spawnSync('bash', [installer, 'gh'], { encoding: 'utf8', env, timeout: 5000 });
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(env.CURL_LOG, 'utf8').trim().split('\n').length, 2);
  assert.equal(fs.existsSync(env.CHECKSUM_LOG), false);
  assert.equal(fs.existsSync(env.TAR_LOG), false);
  assert.equal(fs.existsSync(path.join(dir, 'installed/gh')), false);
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

test('jq tool installer selects and verifies x86_64, aarch64, and arm64 binaries', (t) => {
  const jqChecksums = {
    x86_64: '5942c9b0934e510ee61eb3e30273f1b3fe2590df93933a93d7c58b81d19c8ff5',
    aarch64: '4dd2d8a0661df0b22f1bb9a1f9830f06b6f3b8f7d91211a1ef5d7c4f06a8b4a5',
    arm64: '4dd2d8a0661df0b22f1bb9a1f9830f06b6f3b8f7d91211a1ef5d7c4f06a8b4a5',
  };
  for (const [hostArch, releaseArch] of [
    ['x86_64', 'amd64'],
    ['aarch64', 'arm64'],
    ['arm64', 'arm64'],
  ]) {
    const { dir, env } = fixture(t);
    env.TEST_UNAME = hostArch;
    env.EXPECTED_CHECKSUM = jqChecksums[hostArch];
    const result = spawnSync('bash', [installer, 'jq'], { encoding: 'utf8', env, timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    const fetch = fs.readFileSync(env.CURL_LOG, 'utf8');
    assert.ok(fetch.includes(`jq-1.7.1/jq-linux-${releaseArch}`));
    const [checkedDigest] = fs.readFileSync(env.CHECKSUM_LOG, 'utf8').trim().split(/\s+/);
    assert.equal(checkedDigest, jqChecksums[hostArch]);
    assert.equal(fs.statSync(path.join(dir, 'installed/jq')).mode & 0o777, 0o755);
  }
});
