import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (name) => fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8');
const extract = (name) => {
  const match = read(name).match(
    /          # BEGIN publisher storage contract\n([\s\S]*?)          # END publisher storage contract/
  );
  assert.ok(match, `missing storage gate: ${name}`);
  return match[1]
    .split('\n')
    .map((line) => line.replace(/^          /, ''))
    .join('\n');
};
function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stub = `#!${process.execPath}
const fs=require('node:fs'), path=require('node:path');
const cmd=path.basename(process.argv[1]), args=process.argv.slice(2), e=process.env;
if(cmd==='id') console.log(args[0]==='-u'?'1003':e.FAKE_USER);
else if(cmd==='hostname') console.log('bc-edge-1');
else if(cmd==='stat') console.log('700');
else if(cmd==='realpath') console.log(args[0]);
else if(cmd==='df') console.log('Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 20000000 1000000 '+e.FAKE_FREE+' 5% /');
else if(cmd==='docker') {
 fs.appendFileSync(e.CALL_LOG,JSON.stringify(args)+'\\n');
 if(args[0]!=='--host'||args[1]!==e.DOCKER_HOST)process.exit(91);
 const a=args.slice(2);
 if(a[0]==='info')console.log(a[2].includes('SecurityOptions')?e.FAKE_SECURITY:e.FAKE_ROOT);
 else if(a[0]==='ps'){if(e.FAKE_PS_FAIL)process.exit(92);console.log(e.FAKE_ACTIVE);}
 else if(a[0]==='system'&&a[1]==='df')console.log('Build cache measured');
 else if(a.join(' ')==='builder prune --force --filter until=1h --keep-storage=256MB')console.log('reclaimed bounded cache');
 else process.exit(92);
} else process.exit(93);
`;
  for (const command of ['id', 'hostname', 'stat', 'realpath', 'df', 'docker'])
    fs.writeFileSync(path.join(dir, command), stub, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${dir}:${process.env.PATH}`,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'GroepOnline/chefgroep-commander',
    RUNNER_NAME: 'bc-edge-1-commander-publisher',
    RUNNER_OS: 'Linux',
    RUNNER_ARCH: 'ARM64',
    HOME: '/home/ghr-commander-publisher',
    RUNNER_TEMP: dir,
    DOCKER_HOST: 'unix:///run/user/1003/docker.sock',
    DOCKER_CONTEXT: '',
    RECLAIM_BUILD_CACHE: 'false',
    FAKE_USER: 'ghr-commander-publisher',
    FAKE_ROOT: '/home/ghr-commander-publisher/.local/share/docker',
    FAKE_SECURITY: '["name=rootless"]',
    FAKE_ACTIVE: '',
    FAKE_FREE: '6000000',
    CALL_LOG: path.join(dir, 'calls'),
    ...overrides,
  };
  const result = spawnSync('bash', ['-c', extract('release-publisher-smoke.yml')], {
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  const calls = fs.existsSync(env.CALL_LOG) ? fs.readFileSync(env.CALL_LOG, 'utf8') : '';
  return { ...result, calls };
}
test('publisher workflows have identical storage gates and preserve smoke isolation', () => {
  assert.equal(extract('release-artifact.yml'), extract('release-publisher-smoke.yml'));
  const smoke = read('release-publisher-smoke.yml');
  assert.match(smoke, /reclaim_build_cache:[\s\S]*?type: boolean\n        default: false/);
  assert.doesNotMatch(smoke, /uses:|actions\/checkout|contents: write|packages: write/);
  assert.doesNotMatch(
    extract('release-artifact.yml'),
    /system prune|image prune|volume prune|container prune|rm -rf/
  );
  assert.equal(
    spawnSync('bash', ['-n'], { input: extract('release-artifact.yml'), encoding: 'utf8' }).status,
    0
  );
});
test('normal publication checks headroom without deleting cache', (t) => {
  const r = fixture(t);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.calls, /prune/);
});
test('explicit maintenance prunes only old build cache with bounded retention', (t) => {
  const r = fixture(t, { RECLAIM_BUILD_CACHE: 'true' });
  assert.equal(r.status, 0, r.stderr);
  const calls = r.calls
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((a) => a.includes('prune'));
  assert.deepEqual(calls, [
    [
      '--host',
      'unix:///run/user/1003/docker.sock',
      'builder',
      'prune',
      '--force',
      '--filter',
      'until=1h',
      '--keep-storage=256MB',
    ],
  ]);
});
test('low space fails closed both without and after cleanup', (t) => {
  for (const mode of ['false', 'true']) {
    const r = fixture(t, { FAKE_FREE: '1000', RECLAIM_BUILD_CACHE: mode });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /less than 4 GiB/);
  }
});
test('untrusted context endpoint account root and active containers cannot prune', (t) => {
  const cases = [
    { GITHUB_REF: 'refs/pull/1/merge' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REPOSITORY: 'attacker/repo' },
    { DOCKER_HOST: 'unix:///var/run/docker.sock' },
    { DOCKER_CONTEXT: 'elsewhere' },
    { FAKE_USER: 'root' },
    { FAKE_ROOT: '/var/lib/docker' },
    { FAKE_SECURITY: '["name=seccomp"]' },
    { FAKE_ACTIVE: 'production-container' },
    { RECLAIM_BUILD_CACHE: 'yes' },
  ];
  for (const override of cases) {
    const r = fixture(t, { RECLAIM_BUILD_CACHE: 'true', ...override });
    assert.equal(r.status, 1, JSON.stringify(override) + r.stderr);
    assert.doesNotMatch(r.calls, /prune/);
  }
});
test('an unreadable container state cannot be read as no containers', (t) => {
  const r = fixture(t, { FAKE_PS_FAIL: '1', RECLAIM_BUILD_CACHE: 'true' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /container state unreadable/);
  assert.doesNotMatch(r.calls, /prune/);
});
test('missing free-space observation is not treated as capacity', (t) => {
  const r = fixture(t, { FAKE_FREE: 'unknown', RECLAIM_BUILD_CACHE: 'true' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unreadable/);
  assert.doesNotMatch(r.calls, /prune/);
});
