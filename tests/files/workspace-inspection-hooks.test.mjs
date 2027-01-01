import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { inspectWorkspace } from '../../packages/files/src/workspace-guard.js';

function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function repository(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-inspection-hooks-'));
  const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-inspection-home-'));
  const previousHome = process.env.HOME;
  const previousXdg = process.env.XDG_CONFIG_HOME;
  process.env.HOME = isolatedHome;
  process.env.XDG_CONFIG_HOME = isolatedHome;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdg;
    await fs.rm(isolatedHome, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  });
  git(root, 'init', '-q');
  git(root, 'config', 'maintenance.auto', 'false');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Commander Test');
  await fs.writeFile(path.join(root, '.gitattributes'), 'file.txt filter=probe\n');
  await fs.writeFile(path.join(root, 'file.txt'), 'unchanged\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'initial');
  return root;
}

for (const filter of ['clean', 'process']) {
  test(`workspace inspection rejects ${filter} filters before they execute`, async (t) => {
    const root = await repository(t);
    const marker = path.join(root, '.git', 'filter-executed');
    git(
      root,
      'config',
      `filter.probe.${filter}`,
      filter === 'clean'
        ? 'printf executed > .git/filter-executed; cat'
        : 'printf executed > .git/filter-executed; exit 1'
    );
    await fs.writeFile(path.join(root, 'file.txt'), 'unchanged\n');
    const future = new Date(Date.now() + 10_000);
    await fs.utimes(path.join(root, 'file.txt'), future, future);
    let error;
    try {
      await inspectWorkspace(root);
    } catch (caught) {
      error = caught;
    }
    assert.equal(
      await fs.stat(marker).then(
        () => true,
        () => false
      ),
      false,
      'inspection executed the repository filter'
    );
    assert.equal(error?.code, 'WORKSPACE_UNSAFE_GIT_CONFIG');
  });
}

test('workspace inspection ignores global clean filters without executing them', async (t) => {
  const root = await repository(t);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-filter-home-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const marker = path.join(root, '.git', 'global-filter-executed');
  await fs.writeFile(
    path.join(home, '.gitconfig'),
    `[filter "probe"]\n  clean = printf executed > ${marker}; cat\n`
  );
  const originalHome = process.env.HOME;
  try {
    process.env.HOME = home;
    await fs.writeFile(path.join(root, 'file.txt'), 'changed\n');
    assert.equal((await inspectWorkspace(root)).dirty, true);
    assert.equal(
      await fs.stat(marker).then(
        () => true,
        () => false
      ),
      false,
      'inspection executed a global clean filter'
    );
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
  }
});

test('workspace inspection rejects gitlinks before descending into submodule configuration', async (t) => {
  const root = await repository(t);
  const head = git(root, 'rev-parse', 'HEAD');
  git(root, 'update-index', '--add', '--cacheinfo', `160000,${head},child`);
  await assert.rejects(() => inspectWorkspace(root), {
    code: 'WORKSPACE_UNSUPPORTED_SUBMODULES',
  });
});

test('workspace inspection disables fsmonitor and leaves the index unchanged', async (t) => {
  const root = await repository(t);
  const marker = path.join(root, '.git', 'fsmonitor-executed');
  const hook = path.join(root, '.git', 'probe-fsmonitor');
  await fs.writeFile(hook, '#!/bin/sh\nprintf executed > .git/fsmonitor-executed\n', {
    mode: 0o700,
  });
  git(root, 'config', 'core.fsmonitor', hook);
  await fs.writeFile(path.join(root, 'file.txt'), 'unchanged\n');
  const future = new Date(Date.now() + 10_000);
  await fs.utimes(path.join(root, 'file.txt'), future, future);
  const index = await fs.readFile(path.join(root, '.git', 'index'));
  assert.equal((await inspectWorkspace(root)).dirty, false);
  assert.equal(
    await fs.stat(marker).then(
      () => true,
      () => false
    ),
    false
  );
  assert.deepEqual(await fs.readFile(path.join(root, '.git', 'index')), index);
});

test('workspace git subprocesses exclude service secrets and ambient Git routing', async (t) => {
  const root = await repository(t);
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-git-env-'));
  t.after(() => fs.rm(bin, { recursive: true, force: true }));
  const originalPath = process.env.PATH;
  // A test-owned executable checks the actual subprocess environment before
  // forwarding to Git. It reports only exit status, never credential values.
  const quotedPath = originalPath.replaceAll("'", "'\\''");
  // Shell, not Node: os.tmpdir() lives inside this ESM package, so a require()
  // wrapper is parsed as a module and never reaches the real git binary.
  await fs.writeFile(
    path.join(bin, 'git'),
    `#!/bin/sh
set -eu
if [ -n "\${COMMANDER_MCP_TOKEN+x}" ]; then exit 97; fi
printenv | awk -F= 'index($1, "GIT_") == 1 { exit 97 }'
export PATH='${quotedPath}'
exec git "$@"
`,
    { mode: 0o700 }
  );
  const moduleUrl = new URL('../../packages/files/src/workspace-guard.js', import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    const { inspectWorkspace } = await import(${JSON.stringify(moduleUrl)});
    console.log(JSON.stringify(await inspectWorkspace(process.argv[1])));
  `,
      root,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${originalPath}`,
        COMMANDER_MCP_TOKEN: 'test-only-service-secret',
        GIT_DIR: path.join(root, 'not-a-repository'),
        GIT_CONFIG_COUNT: 'invalid-inherited-config',
      },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  const observed = JSON.parse(child.stdout);
  assert.equal(observed.root, root);
  assert.equal(observed.dirty, false);
});

test('workspace inspection runs pre-status checks concurrently after top-level check and before status', async (t) => {
  const root = await repository(t);
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-git-parallel-'));
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-git-barrier-'));
  const logFile = path.join(stateDir, 'events.log');
  t.after(async () => {
    await fs.rm(bin, { recursive: true, force: true });
    await fs.rm(stateDir, { recursive: true, force: true });
  });
  const originalPath = process.env.PATH;
  const quotedPath = originalPath.replaceAll("'", "'\\''");
  const quotedState = stateDir.replaceAll("'", "'\\''");
  const quotedLog = logFile.replaceAll("'", "'\\''");
  await fs.writeFile(
    path.join(bin, 'git'),
    `#!/bin/sh
set -eu
cmd=""
sub=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-c" ] || [ "$prev" = "-C" ]; then
    prev=""
    continue
  fi
  case "$arg" in
    --no-optional-locks) ;;
    -c|-C) prev="$arg" ;;
    *)
      if [ -z "$cmd" ]; then
        cmd="$arg"
      elif [ -z "$sub" ]; then
        sub="$arg"
      fi
      ;;
  esac
done
tag="$cmd:$sub"
printf 'start %s\\n' "$tag" >> '${quotedLog}'
case "$tag" in
  config:--null|ls-files:--stage|rev-parse:--verify)
    : > '${quotedState}'/"$cmd".arrived
    i=0
    while [ "$i" -lt 200 ]; do
      if [ -f '${quotedState}/config.arrived' ] && [ -f '${quotedState}/ls-files.arrived' ] && [ -f '${quotedState}/rev-parse.arrived' ]; then
        break
      fi
      sleep 0.01
      i=$((i + 1))
    done
    if [ "$i" -ge 200 ]; then
      printf 'barrier-timeout %s\\n' "$tag" >> '${quotedLog}'
      exit 98
    fi
    ;;
esac
export PATH='${quotedPath}'
git "$@"
rc=$?
printf 'end %s\\n' "$tag" >> '${quotedLog}'
exit "$rc"
`,
    { mode: 0o700 }
  );
  const moduleUrl = new URL('../../packages/files/src/workspace-guard.js', import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    const { inspectWorkspace } = await import(${JSON.stringify(moduleUrl)});
    console.log(JSON.stringify(await inspectWorkspace(process.argv[1])));
  `,
      root,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${originalPath}` },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  const observed = JSON.parse(child.stdout);
  assert.equal(observed.dirty, false);

  const events = (await fs.readFile(logFile, 'utf8')).trim().split('\n');
  assert.equal(events[0], 'start rev-parse:--show-toplevel');
  assert.equal(events[1], 'end rev-parse:--show-toplevel');
  const middle = events.slice(2, 8);
  assert.deepEqual(
    middle.filter((line) => line.startsWith('start ')).sort(),
    ['start config:--null', 'start ls-files:--stage', 'start rev-parse:--verify']
  );
  assert.deepEqual(
    middle.filter((line) => line.startsWith('end ')).sort(),
    ['end config:--null', 'end ls-files:--stage', 'end rev-parse:--verify']
  );
  assert.equal(events[8], 'start status:--porcelain=v2');
  assert.equal(events[9], 'end status:--porcelain=v2');
  assert.equal(events.length, 10);
});

test('workspace inspection enforces unsafe config precedence over submodules and blocks git status', async (t) => {
  const root = await repository(t);
  const marker = path.join(root, '.git', 'filter-executed');
  const head = git(root, 'rev-parse', 'HEAD');
  git(root, 'update-index', '--add', '--cacheinfo', `160000,${head},child`);
  git(root, 'config', 'filter.probe.clean', 'printf executed > .git/filter-executed; cat');

  const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-git-precedence-'));
  const logFile = path.join(bin, 'calls.log');
  t.after(() => fs.rm(bin, { recursive: true, force: true }));
  const originalPath = process.env.PATH;
  const quotedPath = originalPath.replaceAll("'", "'\\''");
  const quotedLog = logFile.replaceAll("'", "'\\''");
  await fs.writeFile(
    path.join(bin, 'git'),
    `#!/bin/sh
set -eu
cmd=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-c" ] || [ "$prev" = "-C" ]; then
    prev=""
    continue
  fi
  case "$arg" in
    --no-optional-locks) ;;
    -c|-C) prev="$arg" ;;
    *)
      if [ -z "$cmd" ]; then cmd="$arg"; fi
      ;;
  esac
done
export PATH='${quotedPath}'
git "$@"
rc=$?
printf 'end %s\\n' "$cmd" >> '${quotedLog}'
exit "$rc"
`,
    { mode: 0o700 }
  );
  const moduleUrl = new URL('../../packages/files/src/workspace-guard.js', import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    const { inspectWorkspace } = await import(${JSON.stringify(moduleUrl)});
    try {
      await inspectWorkspace(process.argv[1]);
      console.log(JSON.stringify({ ok: true }));
    } catch (err) {
      console.log(JSON.stringify({ ok: false, code: err.code }));
    }
  `,
      root,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${originalPath}` },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { ok: false, code: 'WORKSPACE_UNSAFE_GIT_CONFIG' });
  assert.equal(
    await fs.stat(marker).then(
      () => true,
      () => false
    ),
    false,
    'clean filter must not execute'
  );
  const calls = (await fs.readFile(logFile, 'utf8')).trim().split('\n');
  assert.equal(calls.includes('end status'), false, 'git status must not run after pre-status failure');
  assert.deepEqual(calls.slice(1).sort(), ['end config', 'end ls-files', 'end rev-parse']);
});

