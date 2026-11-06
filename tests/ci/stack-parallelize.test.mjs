import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../scripts/stack-parallelize.mjs'
);

function gitEnv() {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: 'stack',
    GIT_AUTHOR_EMAIL: 'stack@test',
    GIT_COMMITTER_NAME: 'stack',
    GIT_COMMITTER_EMAIL: 'stack@test',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    HUSKY: '0',
  };
}

function git(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: gitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')}\n${result.stderr}${result.stdout}`);
  }
  return result.stdout.trim();
}

function run(args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: gitEnv(),
  });
}

function initFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-parallel-'));
  git(dir, ['init', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep\n');
  fs.writeFileSync(path.join(dir, 'drop.txt'), 'one\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'base']);
  git(dir, ['checkout', '-b', 'side']);
  fs.writeFileSync(path.join(dir, 'drop.txt'), 'two\n');
  fs.writeFileSync(path.join(dir, 'added.txt'), 'added\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'side']);
  const side = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', 'main']);
  git(dir, ['rm', 'drop.txt']);
  git(dir, ['commit', '-m', 'drop']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  return { dir, side, base };
}

test('drops a skipped path and replays two layers together', () => {
  const { dir, side, base } = initFixture();
  git(dir, ['checkout', '-b', 'other', base]);
  fs.writeFileSync(path.join(dir, 'other.txt'), 'other\n');
  git(dir, ['add', 'other.txt']);
  git(dir, ['commit', '-m', 'other']);
  const other = git(dir, ['rev-parse', 'HEAD']);
  const work = path.join(dir, 'work');
  const result = run([
    '--repo',
    dir,
    '--base',
    base,
    '--layer',
    `probe:${side}`,
    '--layer',
    `other:${other}`,
    '--skip',
    'drop.txt',
    '--work-root',
    work,
    '--update-ref',
    'probe=refs/heads/probe-replay',
  ]);
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  const report = JSON.parse(result.stdout);
  const probe = report.layers.find((layer) => layer.name === 'probe');
  const files = git(dir, ['ls-tree', '-r', '--name-only', probe.tree]).split('\n').sort();
  assert.deepEqual(files, ['added.txt', 'keep.txt']);
  assert.equal(git(dir, ['rev-parse', 'probe-replay^{tree}']), probe.tree);
  const pair = report.pairs.find((item) => item.left === 'probe' && item.right === 'other');
  assert.equal(pair.clean, true);
  assert.deepEqual(pair.conflicts, []);
  assert.equal(fs.existsSync(work), false);
});

test('stops when a commit conflicts outside the skip list', () => {
  const { dir, base } = initFixture();
  git(dir, ['checkout', '-b', 'clash', 'side']);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'from-side\n');
  git(dir, ['add', 'keep.txt']);
  git(dir, ['commit', '-m', 'clash side']);
  const clash = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', 'main']);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'from-main\n');
  git(dir, ['add', 'keep.txt']);
  git(dir, ['commit', '-m', 'clash main']);
  const moved = git(dir, ['rev-parse', 'HEAD']);
  const result = run([
    '--repo',
    dir,
    '--base',
    moved,
    '--layer',
    `probe:${clash}`,
    '--skip',
    'drop.txt',
    '--work-root',
    path.join(dir, 'work'),
    '--update-ref',
    'probe=refs/heads/probe-replay',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unexpected conflicts: keep\.txt/);
  assert.throws(() => git(dir, ['rev-parse', '--verify', 'probe-replay']));
  assert.equal(base.length > 0, true);
});
