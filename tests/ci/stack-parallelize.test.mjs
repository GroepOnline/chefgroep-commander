import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parallelize, parseMergeTreeReport } from '../../scripts/stack-parallelize.mjs';

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../scripts/stack-parallelize.mjs'
);
const quote = (value) => `'${value.replace(/'/g, `'\\''`)}'`;

function gitEnv() {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'stack',
    GIT_AUTHOR_EMAIL: 'stack@test',
    GIT_COMMITTER_NAME: 'stack',
    GIT_COMMITTER_EMAIL: 'stack@test',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX'])
    delete env[key];
  return env;
}

function git(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: gitEnv() });
  assert.equal(result.status, 0, `git ${args.join(' ')}\n${result.stderr}${result.stdout}`);
  return result.stdout.trim();
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-stack-test-'));
  const repo = path.join(root, 'repo');
  const work = path.join(root, 'work');
  fs.mkdirSync(repo);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(repo, ['init', '-b', 'main']);
  const commit = (files, message = 'change') => {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(repo, file);
      if (content === null) fs.rmSync(target);
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
      }
    }
    git(repo, ['add', '-A', '--', ...Object.keys(files)]);
    git(repo, ['commit', '-m', message]);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const base = commit({ 'keep.txt': 'keep\n', 'drop.txt': 'one\n' }, 'base');
  const side = (name, files, from = base) => {
    git(repo, ['checkout', '-b', name, from]);
    const sha = commit(files, name);
    git(repo, ['checkout', 'main']);
    return sha;
  };
  const run = (args, { defaultRoot = false, env = {} } = {}) =>
    spawnSync(
      process.execPath,
      [script, '--repo', repo, ...(defaultRoot ? [] : ['--work-root', work]), ...args],
      { encoding: 'utf8', env: { ...gitEnv(), ...env }, timeout: 30000, maxBuffer: 4 * 1024 * 1024 }
    );
  const hook = (body, name = 'pre-commit') => {
    const file = `.githooks/${name}`;
    fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
    fs.writeFileSync(path.join(repo, file), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
    git(repo, ['add', file]);
    git(repo, ['commit', '-m', 'install normal hook']);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const enableHooks = () => git(repo, ['config', 'core.hooksPath', '.githooks']);
  const tree = (ref) => git(repo, ['rev-parse', `${ref}^{tree}`]);
  return { root, repo, work, base, commit, side, run, hook, enableHooks, tree };
}

function report(result) {
  assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout);
}

function content(f, ref, file) {
  return git(f.repo, ['show', `${ref}:${file}`]);
}
function files(f, ref) {
  return git(f.repo, ['ls-tree', '-r', '--name-only', ref]).split('\n');
}
function failed(result, pattern) {
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
}

test('restores clean skipped modifications and additions while replaying independent layers', (t) => {
  const f = fixture(t);
  const left = f.side('left', { 'drop.txt': 'two\n', 'skip-new.txt': 'discard\n', 'a.txt': 'a\n' });
  const right = f.side('right', { 'b.txt': 'b\n' });
  const result = report(
    f.run([
      '--base',
      f.base,
      '--layer',
      `left:${left}`,
      '--layer',
      `right:${right}`,
      '--skip',
      'drop.txt',
      '--skip',
      'skip-new.txt',
    ])
  );
  assert.equal(content(f, result.layers[0].head, 'drop.txt'), 'one');
  assert.ok(!files(f, result.layers[0].tree).includes('skip-new.txt'));
  assert.equal(content(f, result.layers[0].head, 'a.txt'), 'a');
  assert.deepEqual(result.pairs, [{ left: 'left', right: 'right', clean: true, conflicts: [] }]);
  assert.equal(fs.existsSync(f.work), false);
  assert.equal(git(f.repo, ['status', '--porcelain']), '');
});

test('a skipped modify/delete conflict retains the base deletion', (t) => {
  const f = fixture(t);
  const side = f.side('side', { 'drop.txt': 'two\n', 'added.txt': 'added\n' });
  const base = f.commit({ 'drop.txt': null });
  const result = report(f.run(['--base', base, '--layer', `one:${side}`, '--skip', 'drop.txt']));
  assert.deepEqual(files(f, result.layers[0].tree).sort(), ['added.txt', 'keep.txt']);
});

test('a skipped content conflict restores existing base contents', (t) => {
  const f = fixture(t);
  const side = f.side('side', { 'drop.txt': 'side\n', 'added.txt': 'added\n' });
  const base = f.commit({ 'drop.txt': 'base\n' });
  const result = report(f.run(['--base', base, '--layer', `one:${side}`, '--skip', 'drop.txt']));
  assert.equal(content(f, result.layers[0].head, 'drop.txt'), 'base');
});

test('skips filtered-only and already-applied empty commits', (t) => {
  const f = fixture(t);
  const filtered = f.side('filtered', { 'drop.txt': 'two\n' });
  const included = f.side('included', { 'included.txt': 'yes\n' });
  let result = report(
    f.run(['--base', f.base, '--layer', `one:${filtered}`, '--skip', 'drop.txt'])
  );
  assert.equal(result.layers[0].head, f.base);
  assert.deepEqual(result.layers[0].skipped, [filtered]);
  result = report(f.run(['--base', included, '--layer', `one:${included}`]));
  assert.equal(result.layers[0].head, included);
  assert.deepEqual(result.layers[0].skipped, [included]);
});

test('never replaces an existing work root or layer directory', (t) => {
  const f = fixture(t);
  const side = f.side('side', { 'a.txt': 'a\n' });
  fs.mkdirSync(path.join(f.work, 'one'), { recursive: true });
  const sentinel = path.join(f.work, 'one', 'valuable.txt');
  fs.writeFileSync(sentinel, 'preserve');
  failed(f.run(['--base', f.base, '--layer', `one:${side}`]), /EEXIST/);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'preserve');
  assert.equal(git(f.repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gm).length, 1);
});

test('rejects in-repository work roots including symlinked parents', (t) => {
  const f = fixture(t);
  const side = f.side('side', { 'a.txt': 'a\n' });
  const link = path.join(f.root, 'repo-link');
  fs.symlinkSync(f.repo, link, 'dir');
  for (const work of [path.join(f.repo, 'work'), path.join(link, 'work')]) {
    failed(
      f.run(['--base', f.base, '--layer', `one:${side}`, '--work-root', work]),
      /outside the repository/
    );
  }
  assert.equal(fs.existsSync(path.join(f.repo, 'work')), false);
});

test('default work roots are outside the source and normal pre-commit hooks execute', (t) => {
  const f = fixture(t);
  const marker = path.join(f.root, 'hook-cwd');
  const base = f.hook(`printf '%s\\n' "$PWD" > ${quote(marker)}`);
  const side = f.side('side', { 'a.txt': 'a\n' }, base);
  f.enableHooks();
  report(f.run(['--base', base, '--layer', `one:${side}`], { defaultRoot: true }));
  const cwd = fs.readFileSync(marker, 'utf8').trim();
  assert.ok(!cwd.startsWith(`${f.repo}${path.sep}`));
  assert.equal(fs.existsSync(cwd), false);
});

test('normal commit hook rejection fails replay and cleans owned worktrees', (t) => {
  const f = fixture(t);
  const base = f.hook('echo required-hook-rejected >&2; exit 42');
  const side = f.side('side', { 'a.txt': 'a\n' }, base);
  f.enableHooks();
  failed(f.run(['--base', base, '--layer', `one:${side}`]), /required-hook-rejected/);
  assert.equal(fs.existsSync(f.work), false);
});

test('missing Husky shims cannot silently bypass a tracked pre-commit hook', (t) => {
  const f = fixture(t);
  const base = f.commit({ '.husky/pre-commit': 'exit 42\n' });
  const side = f.side('side', { 'a.txt': 'a\n' }, base);
  git(f.repo, ['config', 'core.hooksPath', '.husky/_']);
  failed(f.run(['--base', base, '--layer', `one:${side}`]), /missing Husky shim/);
  assert.equal(fs.existsSync(f.work), false);
});

test('generated graph conflicts are regenerated by normal commit hooks', (t) => {
  const f = fixture(t);
  f.commit({ 'left.txt': 'L0\n', 'right.txt': 'R0\n', 'graph.txt': 'L0\nR0\n' });
  const base = f.hook('cat left.txt right.txt > graph.txt; git add -- graph.txt');
  f.enableHooks();
  const side = f.side('side', { 'left.txt': 'L1\n' }, base);
  const main = f.commit({ 'right.txt': 'R1\n' });
  const result = report(f.run(['--base', main, '--layer', `one:${side}`, '--graph', 'graph.txt']));
  assert.equal(content(f, result.layers[0].head, 'graph.txt'), 'L1\nR1');
});

test('waits for every replay before cleaning up after a sibling conflict', (t) => {
  const f = fixture(t);
  const marker = path.join(f.root, 'slow-finished');
  const base = f.hook(
    `if test -f slow.txt; then sleep 0.3; test -d "$PWD"; printf done > ${quote(marker)}; fi`
  );
  const clash = f.side('clash', { 'keep.txt': 'side\n' }, base);
  const slow = f.side('slow', { 'slow.txt': 'slow\n' }, base);
  const main = f.commit({ 'keep.txt': 'main\n' });
  f.enableHooks();
  failed(
    f.run(['--base', main, '--layer', `clash:${clash}`, '--layer', `slow:${slow}`]),
    /unexpected conflicts: keep\.txt/
  );
  assert.equal(fs.readFileSync(marker, 'utf8'), 'done');
  assert.equal(fs.existsSync(f.work), false);
});

test('pins the base before post-checkout hooks can move its symbolic input', (t) => {
  const f = fixture(t);
  const next = path.join(f.root, 'next-base');
  const base = f.hook(
    `git update-ref refs/heads/replay-base "$(cat ${quote(next)})"`,
    'post-checkout'
  );
  const left = f.side('left', { 'a.txt': 'a\n' }, base);
  const right = f.side('right', { 'b.txt': 'b\n' }, base);
  const intruder = f.side('intruder', { 'intruder.txt': 'unexpected\n' }, base);
  fs.writeFileSync(next, intruder);
  git(f.repo, ['update-ref', 'refs/heads/replay-base', base]);
  f.enableHooks();
  const result = report(
    f.run(['--base', 'replay-base', '--layer', `left:${left}`, '--layer', `right:${right}`])
  );
  assert.equal(result.base, base);
  assert.equal(git(f.repo, ['rev-parse', 'replay-base']), intruder);
  for (const layer of result.layers) assert.ok(!files(f, layer.head).includes('intruder.txt'));
});

test('publishes verified layers in one ref transaction', (t) => {
  const f = fixture(t);
  const left = f.side('left', { 'a.txt': 'a\n' });
  const right = f.side('right', { 'b.txt': 'b\n' });
  const result = report(
    f.run([
      '--base',
      f.base,
      '--layer',
      `left:${left}`,
      '--layer',
      `right:${right}`,
      '--expect',
      `left:${f.tree(left)}`,
      '--expect',
      `right:${f.tree(right)}`,
      '--update-ref',
      'left=refs/heads/replayed-left',
      '--update-ref',
      'right=refs/heads/replayed-right',
    ])
  );
  for (const layer of result.layers)
    assert.equal(git(f.repo, ['rev-parse', `refs/heads/replayed-${layer.name}`]), layer.head);
});

test('a concurrent ref change prevents all requested updates without overwriting it', (t) => {
  const f = fixture(t);
  const next = path.join(f.root, 'concurrent-head');
  const base = f.hook(`git update-ref refs/heads/dest-right "$(cat ${quote(next)})"`);
  const left = f.side('left', { 'a.txt': 'a\n' }, base);
  const right = f.side('right', { 'b.txt': 'b\n' }, base);
  const concurrent = f.side('concurrent', { 'c.txt': 'c\n' }, base);
  fs.writeFileSync(next, concurrent);
  for (const name of ['left', 'right'])
    git(f.repo, ['update-ref', `refs/heads/dest-${name}`, base]);
  f.enableHooks();
  failed(
    f.run([
      '--base',
      base,
      '--layer',
      `left:${left}`,
      '--layer',
      `right:${right}`,
      '--expect',
      `left:${f.tree(left)}`,
      '--expect',
      `right:${f.tree(right)}`,
      '--update-ref',
      'left=refs/heads/dest-left',
      '--update-ref',
      'right=refs/heads/dest-right',
    ]),
    /cannot lock ref.*dest-right/
  );
  assert.equal(git(f.repo, ['rev-parse', 'dest-left']), base);
  assert.equal(git(f.repo, ['rev-parse', 'dest-right']), concurrent);
});

test('tree mismatch, missing expectations, protected and checked-out refs fail before publication', (t) => {
  const f = fixture(t);
  const side = f.side('side', { 'a.txt': 'a\n' });
  const args = ['--base', f.base, '--layer', `one:${side}`];
  failed(f.run([...args, '--update-ref', 'one=refs/heads/dest']), /requires --expect/);
  failed(
    f.run([...args, '--expect', `one:${f.tree(f.base)}`, '--update-ref', 'one=refs/heads/dest']),
    /does not match/
  );
  failed(
    f.run([...args, '--expect', `one:${f.tree(side)}`, '--update-ref', 'one=refs/heads/main']),
    /non-default/
  );
  git(f.repo, ['checkout', '-b', 'working']);
  failed(
    f.run([...args, '--expect', `one:${f.tree(side)}`, '--update-ref', 'one=refs/heads/working']),
    /checked out/
  );
  assert.equal(
    spawnSync('git', ['-C', f.repo, 'rev-parse', '--verify', 'refs/heads/dest'], { env: gitEnv() })
      .status,
    128
  );
});

test('exported API validates layer names and relative paths before any filesystem mutation', async (t) => {
  const f = fixture(t);
  await assert.rejects(
    parallelize({
      repo: f.repo,
      base: f.base,
      workRoot: f.work,
      layers: [{ name: '../escape', commits: [f.base] }],
    }),
    /invalid layer name/
  );
  await assert.rejects(
    parallelize({
      repo: f.repo,
      base: f.base,
      workRoot: f.work,
      layers: [{ name: 'one', commits: [f.base] }],
      skip: ['../keep.txt'],
    }),
    /repository-relative/
  );
  assert.equal(fs.existsSync(f.work), false);
});

test('a concurrent conversion to a symbolic ref is preserved even at the same old object ID', (t) => {
  const f = fixture(t);
  const base = f.hook('git symbolic-ref refs/heads/dest refs/heads/main');
  const side = f.side('side', { 'a.txt': 'a\n' }, base);
  git(f.repo, ['update-ref', 'refs/heads/dest', base]);
  f.enableHooks();
  failed(
    f.run([
      '--base',
      base,
      '--layer',
      `one:${side}`,
      '--expect',
      `one:${f.tree(side)}`,
      '--update-ref',
      'one=refs/heads/dest',
    ]),
    /symbolic/
  );
  assert.equal(git(f.repo, ['symbolic-ref', 'refs/heads/dest']), 'refs/heads/main');
  assert.equal(git(f.repo, ['rev-parse', 'main']), base);
});

test('a replay cannot remove its required pre-commit hook before committing', (t) => {
  const f = fixture(t);
  f.commit({ '.githooks/README': 'Keep this configured hook directory.\n' });
  const base = f.hook('exit 0');
  const side = f.side('side', { '.githooks/pre-commit': null, 'a.txt': 'a\n' }, base);
  f.enableHooks();
  failed(f.run(['--base', base, '--layer', `one:${side}`]), /required commit hook.*missing/);
});

function huskyFixtureDeps(root) {
  const deps = path.join(root, 'fixture_node_modules');
  const pkgDir = path.join(deps, 'husky');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: 'husky', version: '9.0.0-fixture', bin: { husky: 'bin.mjs' } })
  );
  fs.writeFileSync(
    path.join(pkgDir, 'bin.mjs'),
    [
      'import fs from "node:fs";',
      'fs.mkdirSync(".husky/_", { recursive: true });',
      'fs.writeFileSync(".husky/_/pre-commit", "#!/bin/sh\\nsh .husky/pre-commit\\n", { mode: 0o755 });',
    ].join('\n')
  );
  return deps;
}

test('link-node-modules bootstraps installed Husky and runs its real pre-commit shim', (t) => {
  const f = fixture(t);
  const marker = path.join(f.root, 'husky-ran');
  const base = f.commit({ '.husky/pre-commit': `printf done > ${quote(marker)}\n` });
  const side = f.side('side', { 'a.txt': 'a\n' }, base);
  const dependencies = huskyFixtureDeps(f.root);
  fs.symlinkSync(dependencies, path.join(f.repo, 'node_modules'), 'dir');
  git(f.repo, ['config', 'core.hooksPath', '.husky/_']);
  report(f.run(['--base', base, '--layer', `one:${side}`, '--link-node-modules']));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'done');
});

test('a directory cannot replace a required Husky source hook', (t) => {
  const f = fixture(t);
  const base = f.commit({ '.husky/pre-commit': 'exit 0\n' });
  const side = f.side(
    'side',
    { '.husky/pre-commit': null, '.husky/pre-commit/README': 'not a hook\n', 'a.txt': 'a\n' },
    base
  );
  const dependencies = huskyFixtureDeps(f.root);
  fs.symlinkSync(dependencies, path.join(f.repo, 'node_modules'), 'dir');
  git(f.repo, ['config', 'core.hooksPath', '.husky/_']);
  failed(
    f.run(['--base', base, '--layer', `one:${side}`, '--link-node-modules']),
    /required commit hook.*regular file/
  );
});

test('merge-tree parsing keeps only the conflicted-file section', () => {
  // Real shape: tree OID, conflicted paths, blank separator, then merge-ort
  // messages. `Path updated:` is an informational rename message, not a path.
  const stdout = [
    '6c7f9bb18baa35dcf0728860eab07bccec695401',
    'e/new.txt',
    'keep.txt',
    '',
    'CONFLICT (file location): d/new.txt added in rhs inside a directory that was renamed in lhs, suggesting it should perhaps be moved to e/new.txt.',
    'Path updated: d/extra.txt added in rhs inside a directory that was renamed in lhs; moving it to e/extra.txt.',
    'Auto-merging keep.txt',
    'CONFLICT (content): Merge conflict in keep.txt',
    '',
  ].join('\n');
  assert.deepEqual(parseMergeTreeReport(stdout, 1), ['e/new.txt', 'keep.txt']);
  assert.deepEqual(parseMergeTreeReport(stdout, 0), []);
  // Messages that contain blank lines still never leak into the path list.
  assert.deepEqual(parseMergeTreeReport('oid\na.txt\n\nCONFLICT (x)\n\nmore\n', 1), ['a.txt']);
  assert.throws(() => parseMergeTreeReport('oid\n', 2), /unexpected merge-tree status/);
});
