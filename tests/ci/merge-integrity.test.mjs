import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/check-merge-integrity.mjs', import.meta.url));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-integrity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  // A conflicting merge exits 1; the fixture resolves it afterwards.
  const gitAllow = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'fixture');
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const run = (pre, ...extra) =>
    spawnSync(process.execPath, [script, '--pre', pre, ...extra], { cwd: dir, encoding: 'utf8' });
  return { dir, git, gitAllow, write, commit, run };
}

test('rewrite that keeps the branch change passes', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.write('c.txt', 'base\n');
  f.commit('base');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours');
  f.git('reset', '-q', '--hard', 'HEAD~1');
  f.write('a.txt', 'ours\n');
  f.write('c.txt', 'base\n');
  f.commit('ours replayed');
  const result = f.run(pre);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /merge-integrity: ok/);
});

test('rewrite that reverts the branch change fails', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours');
  f.git('reset', '-q', '--hard', 'HEAD~1');
  f.write('a.txt', 'base\n');
  f.write('d.txt', 'unrelated\n');
  f.commit('reverted');
  const result = f.run(pre);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LOST a\.txt/);
});

test('rewrite to a third state warns but does not fail', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours');
  f.git('reset', '-q', '--hard', 'HEAD~1');
  f.write('a.txt', 'third\n');
  f.commit('third');
  assert.equal(f.run(pre).status, 0);
  const strict = f.run(pre, '--strict');
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /review a\.txt/);
});

test('merge that replaces the branch change with the other side fails', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');
  f.git('checkout', '-q', '-b', 'ours');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours side');
  f.git('checkout', '-q', 'main');
  f.write('a.txt', 'theirs\n');
  f.commit('theirs side');
  f.git('checkout', '-q', 'ours');
  f.gitAllow('merge', '--no-commit', '--no-ff', 'main');
  f.write('a.txt', 'theirs\n');
  f.git('add', '-A');
  f.git('commit', '-q', '-m', 'merge takes theirs');
  const result = f.run(pre);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LOST a\.txt/);
  assert.equal(f.run(pre, '--allow', 'a.txt').status, 0);
});

test('merge that keeps the branch change passes', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.write('c.txt', 'base\n');
  f.commit('base');
  f.git('checkout', '-q', '-b', 'ours');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours side');
  f.git('checkout', '-q', 'main');
  f.write('c.txt', 'theirs\n');
  f.commit('theirs side');
  f.git('checkout', '-q', 'ours');
  f.git('merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  const result = f.run(pre);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /merge-integrity: ok/);
});

test('merge that combines both sides warns for review', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');
  f.git('checkout', '-q', '-b', 'ours');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours side');
  f.git('checkout', '-q', 'main');
  f.write('a.txt', 'theirs\n');
  f.commit('theirs side');
  f.git('checkout', '-q', 'ours');
  f.gitAllow('merge', '--no-commit', '--no-ff', 'main');
  f.write('a.txt', 'combined\n');
  f.git('add', '-A');
  f.git('commit', '-q', '-m', 'merge combines');
  const result = f.run(pre);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /review a\.txt/);
});

test('missing upstream is a no-op', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');
  const result = spawnSync(process.execPath, [script], { cwd: f.dir, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no upstream/);
});

test('--head checks an explicit non-HEAD commit against its matching --pre', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');
  f.git('checkout', '-q', '-b', 'other');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours');
  f.git('reset', '-q', '--hard', 'HEAD~1');
  f.write('a.txt', 'base\n');
  f.write('d.txt', 'unrelated\n');
  const rewritten = f.commit('reverted on other');

  // Switch HEAD back to main and commit a.txt = 'ours\n' so HEAD matches pre
  // (and would PASS if checked), while rewritten (--head) has a.txt = 'base\n'.
  f.git('checkout', '-q', 'main');
  f.write('a.txt', 'ours\n');
  f.commit('ours on main');

  assert.equal(f.run(pre).status, 0, 'HEAD itself matches pre and must pass');

  const result = f.run(pre, '--head', rewritten);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LOST a\.txt/);
  assert.equal(f.run(pre, '--head', rewritten, '--allow', 'a.txt').status, 0);
});

test('--head without --pre handles new-branch SHAs, branch upstreams, and invalid refs', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  const base = f.commit('base');

  // New-branch push with raw commit SHA and no --pre is a valid no-op.
  const noUpstream = spawnSync(process.execPath, [script, '--head', base], {
    cwd: f.dir,
    encoding: 'utf8',
  });
  assert.equal(noUpstream.status, 0, noUpstream.stderr);
  assert.match(noUpstream.stdout, /no upstream/);

  // Invalid --head ref fails closed even without --pre.
  const invalidHead = spawnSync(process.execPath, [script, '--head', 'does-not-exist'], {
    cwd: f.dir,
    encoding: 'utf8',
  });
  assert.equal(invalidHead.status, 2);
  assert.match(invalidHead.stderr, /does not resolve/);

  // Explicit --pre ref that does not resolve fails closed.
  const invalidPre = spawnSync(process.execPath, [script, '--pre', 'does-not-exist'], {
    cwd: f.dir,
    encoding: 'utf8',
  });
  assert.equal(invalidPre.status, 2);
  assert.match(invalidPre.stderr, /does not resolve/);

  // Local branch name passed via --head without --pre resolves its own remote-tracking ref.
  f.git('checkout', '-q', '-b', 'feature');
  f.write('a.txt', 'ours\n');
  const pre = f.commit('ours');
  f.git('update-ref', 'refs/remotes/origin/feature', pre);
  f.git('reset', '-q', '--hard', 'HEAD~1');
  f.write('a.txt', 'base\n');
  f.write('d.txt', 'unrelated\n');
  f.commit('reverted on feature');
  f.git('checkout', '-q', 'main');

  const branchCheck = spawnSync(process.execPath, [script, '--head', 'feature'], {
    cwd: f.dir,
    encoding: 'utf8',
  });
  assert.equal(branchCheck.status, 1);
  assert.match(branchCheck.stderr, /LOST a\.txt/);
});

test('--help usage matches optional --pre/--head flags and rejects missing flag values', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');

  const help = spawnSync(process.execPath, [script, '--help'], {
    cwd: f.dir,
    encoding: 'utf8',
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /\[--pre <ref>\] \[--head <ref>\]/);

  for (const flag of ['--head', '--pre', '--allow']) {
    const missing = spawnSync(process.execPath, [script, flag], {
      cwd: f.dir,
      encoding: 'utf8',
    });
    assert.equal(missing.status, 2, `${flag} without value must exit 2`);
    assert.match(missing.stderr, new RegExp(`${flag} requires a value`));
  }
});

test('running outside a Git work tree fails closed with status 2', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-integrity-nogit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not inside a Git work tree/);
});

test('explicit --pre ref that does not resolve fails closed with status 2', (t) => {
  const f = fixture(t);
  f.write('a.txt', 'base\n');
  f.commit('base');
  const result = f.run('refs/heads/does-not-exist');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--pre ref refs\/heads\/does-not-exist does not resolve/);
});
