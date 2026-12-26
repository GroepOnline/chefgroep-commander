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
