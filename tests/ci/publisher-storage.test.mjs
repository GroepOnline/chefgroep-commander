import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (name) => fs.readFileSync(path.join(root, '.github/workflows', name), 'utf8');
const extract = (name, contract = 'publisher storage') => {
  const match = read(name).match(
    new RegExp(
      `          # BEGIN ${contract} contract\n([\\s\\S]*?)          # END ${contract} contract`
    )
  );
  assert.ok(match, `missing ${contract} gate: ${name}`);
  return match[1]
    .split('\n')
    .map((line) => line.replace(/^          /, ''))
    .join('\n');
};
function fixture(t, overrides = {}, contract = 'publisher storage') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publisher-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const publisherHome =
    contract === 'publisher cold capacity'
      ? path.join(dir, 'publisher')
      : '/home/ghr-commander-publisher';
  const dockerRoot = `${publisherHome}/.local/share/docker`;
  if (contract === 'publisher cold capacity') fs.mkdirSync(dockerRoot, { recursive: true });
  const stub = `#!${process.execPath}
const fs=require('node:fs'), path=require('node:path');
const cmd=path.basename(process.argv[1]), args=process.argv.slice(2), e=process.env;
if(cmd==='id') console.log(args[0]==='-u'?'1003':e.FAKE_USER);
else if(cmd==='hostname') console.log('bc-edge-1');
else if(cmd==='stat') console.log('700');
else if(cmd==='realpath') console.log(args[0]);
else if(cmd==='df') {
 fs.appendFileSync(e.DF_CALL_LOG,JSON.stringify(args)+'\\n');
 const place=args.at(-1)===e.FAKE_ROOT?'root':'temp';
 const free=place==='root'?(e.FAKE_ROOT_FREE??e.FAKE_FREE):(e.FAKE_TEMP_FREE??e.FAKE_FREE);
 console.log('Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 20000000 1000000 '+free+' 5% /');
 if(e.FAKE_DF_FAIL_ON===place)process.exit(94);
}
else if(cmd==='docker') {
 fs.appendFileSync(e.CALL_LOG,JSON.stringify(args)+'\\n');
 if(args[0]!=='--host'||args[1]!==e.DOCKER_HOST)process.exit(91);
 const a=args.slice(2);
 if(a[0]==='info'){if(e.FAKE_INFO_FAIL)process.exit(95);console.log(a[2].includes('SecurityOptions')?e.FAKE_SECURITY:e.FAKE_ROOT);}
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
    HOME: publisherHome,
    RUNNER_TEMP: dir,
    DOCKER_HOST: 'unix:///run/user/1003/docker.sock',
    DOCKER_CONTEXT: '',
    RECLAIM_BUILD_CACHE: 'false',
    FAKE_USER: 'ghr-commander-publisher',
    FAKE_ROOT: dockerRoot,
    FAKE_SECURITY: '["name=rootless"]',
    FAKE_ACTIVE: '',
    FAKE_FREE: '6000000',
    CALL_LOG: path.join(dir, 'calls'),
    DF_CALL_LOG: path.join(dir, 'df-calls'),
    ...overrides,
  };
  const workflow =
    contract === 'publisher cold capacity' ? 'release-artifact.yml' : 'release-publisher-smoke.yml';
  const result = spawnSync('bash', ['-c', extract(workflow, contract)], {
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  const calls = fs.existsSync(env.CALL_LOG) ? fs.readFileSync(env.CALL_LOG, 'utf8') : '';
  const dfCalls = fs.existsSync(env.DF_CALL_LOG)
    ? fs.readFileSync(env.DF_CALL_LOG, 'utf8').trim().split('\n').map(JSON.parse)
    : [];
  return { ...result, calls, dfCalls, dockerRoot, runnerTemp: dir };
}
test('publication reclaims local images only after provenance verification', () => {
  const workflow = read('release-artifact.yml');
  const verify = workflow.indexOf('- name: Verify published artifact and image provenance');
  const cleanup = workflow.indexOf('- name: Reclaim publisher image storage');
  assert.ok(verify >= 0 && cleanup > verify, 'cleanup must follow provenance verification');
  const block = workflow.slice(cleanup);
  assert.match(block, /if: always\(\)/);
  assert.match(
    block,
    /\[\[ -z "\$\{DOCKER_CONTEXT:-\}" && "\$\{DOCKER_HOST:-\}" = "unix:\/\/\/run\/user\/\$\{uid\}\/docker\.sock" \]\]/
  );
  assert.match(block, /image prune --all --force/);
  assert.match(block, /builder prune --force --keep-storage=256MB/);
  assert.match(block, /::warning::Publisher image prune failed after publication\./);
  assert.match(block, /::warning::Publisher build-cache prune failed after publication\./);
  assert.doesNotMatch(block, /system prune|volume prune|container prune|rm -rf/);
});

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

test('cold publication admission follows the unchanged baseline and precedes registry authentication', () => {
  const workflow = read('release-artifact.yml');
  const baseline = workflow.indexOf('# END publisher storage contract');
  const cold = workflow.indexOf('# BEGIN publisher cold capacity contract');
  const coldEnd = workflow.indexOf('# END publisher cold capacity contract');
  const auth = workflow.indexOf('- name: Prepare isolated registry authentication');
  const publish = workflow.indexOf('- name: Gate and publish GitHub Release');
  assert.ok(baseline >= 0 && baseline < cold && cold < coldEnd && coldEnd < auth && auth < publish);
  assert.match(extract('release-artifact.yml'), /"\$free" -ge 4194304/);
  assert.doesNotMatch(read('release-publisher-smoke.yml'), /publisher cold capacity/);
  const guard = extract('release-artifact.yml', 'publisher cold capacity');
  assert.doesNotMatch(guard, /docker login|docker push|prune|rm -rf|gh release/);
  assert.equal(spawnSync('bash', ['-n'], { input: guard, encoding: 'utf8' }).status, 0);
});

test('the shared admission smoke retains its exact 4 GiB boundary', (t) => {
  assert.equal(fixture(t, { FAKE_FREE: '4194303' }).status, 1);
  const r = fixture(t, { FAKE_FREE: '4194304' });
  assert.equal(r.status, 0, r.stderr);
});

test('cold dual-image admission rejects measured and just-under-8-GiB capacity', (t) => {
  for (const free of ['4640000', String(Math.floor(7.99 * 1024 * 1024)), '8388607']) {
    const r = fixture(t, { FAKE_FREE: free }, 'publisher cold capacity');
    assert.equal(r.status, 1, free);
    assert.match(r.stderr, /less than 8 GiB/);
    assert.doesNotMatch(r.calls, /login|push|prune/);
  }
});

test('cold admission accepts exactly 8 GiB on the actual Docker root and runner temp filesystems', (t) => {
  const r = fixture(t, { FAKE_FREE: '8388608' }, 'publisher cold capacity');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.dfCalls, [
    ['-Pk', '--', r.dockerRoot],
    ['-Pk', '--', r.runnerTemp],
  ]);
  assert.deepEqual(r.calls.trim().split('\n').map(JSON.parse), [
    ['--host', 'unix:///run/user/1003/docker.sock', 'info', '--format', '{{.DockerRootDir}}'],
  ]);
});

test('cold admission rejects unreadable or malformed observations on either filesystem', (t) => {
  for (const place of ['root', 'temp']) {
    const failed = fixture(
      t,
      { FAKE_FREE: '8388608', FAKE_DF_FAIL_ON: place },
      'publisher cold capacity'
    );
    assert.equal(failed.status, 1, place);
    assert.match(failed.stderr, /df failed/);
    for (const free of ['', 'unknown', '-1', '8388608.0', '08', '999999999999999999999999']) {
      const r = fixture(
        t,
        {
          FAKE_FREE: '8388608',
          [place === 'root' ? 'FAKE_ROOT_FREE' : 'FAKE_TEMP_FREE']: free,
        },
        'publisher cold capacity'
      );
      assert.equal(r.status, 1, `${place}: ${free}`);
      assert.match(r.stderr, /free space unreadable/);
    }
  }
});

test('cold admission fails closed when the Docker root cannot be resolved', (t) => {
  for (const overrides of [
    { FAKE_INFO_FAIL: '1' },
    { FAKE_ROOT: 'relative' },
    { FAKE_ROOT: '/missing-publisher-docker-root' },
  ]) {
    const r = fixture(t, { FAKE_FREE: '8388608', ...overrides }, 'publisher cold capacity');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Docker root/);
    assert.deepEqual(r.dfCalls, []);
  }
});
