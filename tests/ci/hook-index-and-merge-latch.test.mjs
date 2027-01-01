import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function cleanGitEnv(extra = {}) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_PREFIX',
    'GIT_QUARANTINE_PATH',
    'CHEF_COMMIT_INDEX_FILE',
    'CI',
    'BASE_SHA',
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function initDisposableRepo(dir) {
  const env = cleanGitEnv();
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'hook-test@example.invalid');
  git('config', 'user.name', 'Hook Test');
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
  return { git, env };
}

function setupPreCommitFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'precommit-index-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { git, env } = initDisposableRepo(dir);

  const traceFile = path.join(dir, '.ci-local-trace.json');
  const copyRel = (rel, executable = false) => {
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dst);
    if (executable) fs.chmodSync(dst, 0o755);
  };

  copyRel('.gitattributes');
  copyRel('.githooks/commit-msg', true);
  copyRel('.githooks/kit.json');
  copyRel('.githooks/pre-commit', true);
  copyRel('.githooks/pre-push', true);
  copyRel('.githooks/repo.json');
  copyRel('.verify-gate.json');
  copyRel('.github/workflows/conventional-commit.yml');
  copyRel('scripts/check-conventional-commit.sh', true);
  copyRel('scripts/scan-staged-secrets.sh', true);
  copyRel('scripts/scan_secrets.py');
  copyRel('scripts/verify_gate.py', true);
  copyRel('scripts/verify_gate.sh', true);
  copyRel('scripts/install-hooks.sh', true);
  copyRel('scripts/check_staged_token_limits.py');
  copyRel('scripts/check_ci_parity_hygiene.py', true);
  copyRel('scripts/check-linear-linkage-local.sh', true);
  copyRel('scripts/lint_workflow_policy.py');
  copyRel('scripts/ci-local.sh', true);
  copyRel('scripts/check-merge-integrity.mjs', true);

  // Stub unrelated repo checks so the fixture exercises the real hook + ci-local.sh + index forwarding.
  writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'fixture',
        type: 'module',
        scripts: {
          lint: 'true',
          typecheck: 'true',
          'check:convergence': 'true',
          test: 'true',
        },
      },
      null,
      2
    ) + '\n'
  );
  writeFile(
    path.join(dir, '.github/workflows/ci.yml'),
    'name: CI\non: push\njobs:\n  gate:\n    runs-on: ubuntu-latest\n    steps:\n      - run: python3 scripts/verify_gate.py self-test\n      - run: python3 scripts/check_ci_parity_hygiene.py --tracked\n'
  );
  for (const stub of [
    '.github/scripts/pr-policy.test.mjs',
    'scripts/generate-agent-graph.mjs',
    'scripts/check-version-sync.mjs',
    'scripts/ci/check-repo-hygiene.mjs',
    'scripts/ci/check-codeql-upload-gate.mjs',
    'scripts/ci/release-tag-ownership.mjs',
    'scripts/ci/check-staged-secrets.mjs',
  ]) {
    writeFile(path.join(dir, stub), 'process.exit(0);\n');
  }

  // Spy ci-local.mjs records forwarded CLI args, staged files in the forwarded commit index, and GIT_* isolation.
  writeFile(
    path.join(dir, 'scripts/ci-local.mjs'),
    `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const argv = process.argv.slice(2);
const idxFlag = argv.indexOf('--index-file');
const indexFile = idxFlag >= 0 ? argv[idxFlag + 1] : null;
let stagedFiles = null;
if (indexFile) {
  stagedFiles = execFileSync('git', ['diff', '--name-only', '--cached', 'HEAD'], {
    encoding: 'utf8',
    env: { ...process.env, GIT_INDEX_FILE: indexFile },
  })
    .split('\\n')
    .filter(Boolean);
}
const payload = {
  argv,
  indexFile,
  stagedFiles,
  gitEnv: {
    GIT_DIR: process.env.GIT_DIR ?? null,
    GIT_WORK_TREE: process.env.GIT_WORK_TREE ?? null,
    GIT_INDEX_FILE: process.env.GIT_INDEX_FILE ?? null,
    CHEF_COMMIT_INDEX_FILE: process.env.CHEF_COMMIT_INDEX_FILE ?? null,
  },
};
fs.writeFileSync(${JSON.stringify(traceFile)}, JSON.stringify(payload, null, 2));
console.error('ci-local: ok (full)');
`
  );

  // Two packages with distinct files to verify partial/all commit index forwarding.
  writeFile(path.join(dir, 'packages/files/src/a.js'), 'export const a = 1;\n');
  writeFile(path.join(dir, 'tests/files/a.test.mjs'), 'export const ok = true;\n');
  writeFile(path.join(dir, 'packages/gateway/src/b.mjs'), 'export const b = 1;\n');
  writeFile(path.join(dir, 'tests/gateway/b.test.mjs'), 'export const ok = true;\n');

  git('add', '-A');
  for (const execRel of [
    '.githooks/pre-commit',
    '.githooks/pre-push',
    'scripts/verify_gate.py',
    'scripts/verify_gate.sh',
    'scripts/install-hooks.sh',
  ]) {
    git('update-index', '--chmod=+x', execRel);
  }
  git('commit', '-q', '-m', 'chore: initial fixture');
  git('checkout', '-q', '-b', 'feat/partial-commit');
  git('config', 'core.hooksPath', '.githooks');

  return { dir, git, env, traceFile };
}

test('git commit --only forwards the temporary commit index to ci-local.mjs and isolates GIT_* vars', (t) => {
  const { dir, git, env, traceFile } = setupPreCommitFixture(t);

  // Stage file A in .git/index, then modify file B in worktree and commit ONLY file B.
  writeFile(path.join(dir, 'packages/files/src/a.js'), 'export const a = 2;\n');
  git('add', 'packages/files/src/a.js');
  writeFile(path.join(dir, 'packages/gateway/src/b.mjs'), 'export const b = 2;\n');

  spawnSync(
    'git',
    ['commit', '-q', '--only', 'packages/gateway/src/b.mjs', '-m', 'feat: update b'],
    {
      cwd: dir,
      env,
      encoding: 'utf8',
    }
  );

  assert.ok(fs.existsSync(traceFile), 'ci-local.mjs must run during pre-commit');
  const trace = JSON.parse(fs.readFileSync(traceFile, 'utf8'));
  assert.deepEqual(trace.argv.slice(0, 2), ['--profile', 'full']);
  assert.ok(trace.indexFile, 'pre-commit must forward --index-file to ci-local.mjs');
  assert.deepEqual(
    trace.stagedFiles,
    ['packages/gateway/src/b.mjs'],
    'forwarded commit index must match file B from --only, not staged file A'
  );
  assert.deepEqual(trace.gitEnv, {
    GIT_DIR: null,
    GIT_WORK_TREE: null,
    GIT_INDEX_FILE: null,
    CHEF_COMMIT_INDEX_FILE: null,
  });
});

test('ci-local.sh --tracked uses CHEF_COMMIT_INDEX_FILE and ignores unrelated oversized files in .git/index', (t) => {
  const { dir, git, env } = setupPreCommitFixture(t);

  // Stage an unrelated oversized (>30KB) file A in .git/index, then modify small file B.
  writeFile(
    path.join(dir, 'packages/files/src/a.js'),
    `export const big = '${'x'.repeat(35_000)}';\n`
  );
  git('add', 'packages/files/src/a.js');
  writeFile(path.join(dir, 'packages/gateway/src/b.mjs'), 'export const b = 2;\n');

  // 1. Direct ci-local.sh with CHEF_COMMIT_INDEX_FILE pointing to a temp index (HEAD + small B) must exit 0.
  const tempIndex = path.join(dir, '.git', 'index.partial-test');
  const tempEnv = { ...env, GIT_INDEX_FILE: tempIndex };
  execFileSync('git', ['read-tree', 'HEAD'], { cwd: dir, env: tempEnv });
  execFileSync('git', ['add', 'packages/gateway/src/b.mjs'], { cwd: dir, env: tempEnv });
  const ciRes = spawnSync('bash', ['scripts/ci-local.sh'], {
    cwd: dir,
    env: { ...env, CHEF_COMMIT_INDEX_FILE: tempIndex },
    encoding: 'utf8',
  });
  assert.equal(
    ciRes.status,
    0,
    `ci-local.sh with CHEF_COMMIT_INDEX_FILE must ignore unrelated oversized file in .git/index:\n${ciRes.stdout}\n${ciRes.stderr}`
  );
  assert.match(ciRes.stdout, /token-limit: checked \d+ tracked authored files, 0 over limit/);

  // 2. Real git commit --only must pass the token-limit gate (not block on unrelated staged file A).
  const commitRes = spawnSync(
    'git',
    ['commit', '-q', '--only', 'packages/gateway/src/b.mjs', '-m', 'feat: update b only'],
    {
      cwd: dir,
      env,
      encoding: 'utf8',
    }
  );
  const combined = `${commitRes.stdout}\n${commitRes.stderr}`;
  assert.match(combined, /token-limit: checked \d+ tracked authored files, 0 over limit/);
  assert.doesNotMatch(combined, /token-limit: BLOCK/);
});

test('ci-local.sh with CHEF_COMMIT_INDEX_FILE rejects violating staged workflow blob masked by clean worktree', (t) => {
  const { dir, env } = setupPreCommitFixture(t);

  const wfRel = '.github/workflows/codeql.yml';
  const wfPath = path.join(dir, wfRel);
  writeFile(
    wfPath,
    'name: codeql\non: push\njobs:\n  analyze:\n    "continue-on-error": true\n    steps:\n      - run: echo scan\n'
  );

  // Stage violating workflow blob into a temporary commit index, then overwrite worktree with a clean version.
  const tempIndex = path.join(dir, '.git', 'index.wf-staged-test');
  const tempEnv = { ...env, GIT_INDEX_FILE: tempIndex };
  execFileSync('git', ['read-tree', 'HEAD'], { cwd: dir, env: tempEnv });
  execFileSync('git', ['add', wfRel], { cwd: dir, env: tempEnv });
  writeFile(
    wfPath,
    'name: codeql\non: push\njobs:\n  analyze:\n    steps:\n      - run: echo clean\n'
  );

  // Worktree-only run passes because worktree file is clean.
  const worktreeRes = spawnSync('bash', ['scripts/ci-local.sh'], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
  assert.equal(worktreeRes.status, 0, `${worktreeRes.stdout}\n${worktreeRes.stderr}`);

  // Pre-commit index run must fail closed on the violating staged blob.
  const stagedRes = spawnSync('bash', ['scripts/ci-local.sh'], {
    cwd: dir,
    env: { ...env, CHEF_COMMIT_INDEX_FILE: tempIndex },
    encoding: 'utf8',
  });
  assert.equal(
    stagedRes.status,
    1,
    `ci-local.sh with CHEF_COMMIT_INDEX_FILE must reject violating staged workflow:\n${stagedRes.stdout}\n${stagedRes.stderr}`
  );
  assert.match(stagedRes.stderr, /continue-on-error/);
});

test('git commit -a forwards the temporary commit index to ci-local.mjs and stamps the verified tree', (t) => {
  const { dir, git, env, traceFile } = setupPreCommitFixture(t);

  // Modify tracked file B without staging it, then commit with `git commit -a`.
  writeFile(path.join(dir, 'packages/gateway/src/b.mjs'), 'export const b = 3;\n');

  const commitRes = spawnSync('git', ['commit', '-q', '-a', '-m', 'feat: commit-all b'], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
  assert.equal(commitRes.status, 0, `${commitRes.stdout}\n${commitRes.stderr}`);

  const trace = JSON.parse(fs.readFileSync(traceFile, 'utf8'));
  assert.deepEqual(trace.argv.slice(0, 2), ['--profile', 'full']);
  assert.deepEqual(trace.stagedFiles, ['packages/gateway/src/b.mjs']);
  assert.deepEqual(trace.gitEnv, {
    GIT_DIR: null,
    GIT_WORK_TREE: null,
    GIT_INDEX_FILE: null,
    CHEF_COMMIT_INDEX_FILE: null,
  });

  const committedTree = git('rev-parse', 'HEAD^{tree}');
  const ledgerPath = path.join(dir, '.git', 'chef-verify-gate.json');
  assert.ok(fs.existsSync(ledgerPath), 'pre-commit must record a verify-gate ledger');
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const stampedTrees = ledger.entries.map((entry) => entry.tree);
  assert.ok(
    stampedTrees.includes(committedTree),
    `expected stamped trees ${JSON.stringify(stampedTrees)} to include committed tree ${committedTree}`
  );
});

test('ci-local.sh guards empty array expansion and succeeds with no arguments or index file', (t) => {
  const ciLocalSrc = fs.readFileSync(path.join(ROOT, 'scripts/ci-local.sh'), 'utf8');
  assert.doesNotMatch(
    ciLocalSrc,
    /\$\{#(?:ci_local|prepush)_args\[@\]\}/,
    'scripts/ci-local.sh must not expand ${#*_args[@]} under set -u (fails on Bash < 4.4 when empty)'
  );
  assert.match(
    ciLocalSrc,
    /ci_local_args=\(--profile full\)/,
    'scripts/ci-local.sh must initialize ci_local_args non-empty with --profile full'
  );

  const { dir, git, env, traceFile } = setupPreCommitFixture(t);
  writeFile(path.join(dir, 'packages/gateway/src/b.mjs'), 'export const b = 4;\n');
  git('add', 'packages/gateway/src/b.mjs');

  const res = spawnSync('bash', ['scripts/ci-local.sh'], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.match(res.stderr, /ci-local: ok \(full\)/);
  assert.ok(
    fs.existsSync(traceFile),
    'ci-local.sh should run ci-local.mjs with no extra arguments'
  );
  const trace = JSON.parse(fs.readFileSync(traceFile, 'utf8'));
  assert.deepEqual(trace.argv, ['--profile', 'full']);
});

function setupPrePushFixture(t) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-latch-'));
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));
  const remoteDir = path.join(baseDir, 'remote.git');
  const localDir = path.join(baseDir, 'local');
  fs.mkdirSync(remoteDir);
  fs.mkdirSync(localDir);

  const env = cleanGitEnv();
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main'], { cwd: remoteDir, env });
  const { git } = initDisposableRepo(localDir);
  git('remote', 'add', 'origin', remoteDir);

  for (const [rel, exec] of [
    ['.githooks/pre-push', true],
    ['.githooks/pre-push-repo', true],
    ['.verify-gate.json', false],
    ['scripts/verify_gate.py', true],
    ['scripts/check-linear-linkage-local.sh', true],
    ['scripts/check-merge-integrity.mjs', true],
  ]) {
    const dst = path.join(localDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(ROOT, rel), dst);
    if (exec) fs.chmodSync(dst, 0o755);
  }
  writeFile(path.join(localDir, 'app.txt'), 'base\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'chore: base');
  git('push', '-q', '-u', 'origin', 'main');
  git('config', 'core.hooksPath', '.githooks');

  const stampCurrentTree = () => {
    const res = spawnSync(
      'python3',
      ['scripts/verify_gate.py', 'record', '--gate', 'bash scripts/ci-local.sh'],
      { cwd: localDir, env, encoding: 'utf8' }
    );
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  };

  return { localDir, remoteDir, git, env, stampCurrentTree };
}

test('pre-push blocks a rewritten commit that silently drops a change from the live remote tip', (t) => {
  const { localDir, git, env, stampCurrentTree } = setupPrePushFixture(t);

  // Create and push a feature branch carrying a change to app.txt.
  git('checkout', '-q', '-b', 'feat/1GR-2836-latch');
  writeFile(path.join(localDir, 'app.txt'), 'feature-change\n');
  git('add', 'app.txt');
  stampCurrentTree();
  git('commit', '-q', '-m', 'feat: change app');

  const firstPush = spawnSync('git', ['push', '-u', 'origin', 'feat/1GR-2836-latch'], {
    cwd: localDir,
    env,
    encoding: 'utf8',
  });
  assert.equal(
    firstPush.status,
    0,
    `new branch push with all-zero remote SHA must succeed:\n${firstPush.stdout}\n${firstPush.stderr}`
  );

  // Rewrite history so app.txt silently reverts to base while touching another file.
  git('reset', '-q', '--hard', 'HEAD~1');
  writeFile(path.join(localDir, 'other.txt'), 'unrelated\n');
  git('add', 'other.txt');
  stampCurrentTree();
  git('commit', '-q', '-m', 'feat: unrelated rewrite');

  const secondPush = spawnSync('git', ['push', '--force', 'origin', 'feat/1GR-2836-latch'], {
    cwd: localDir,
    env,
    encoding: 'utf8',
  });
  assert.notEqual(secondPush.status, 0, 'pre-push must reject silent drop of remote tip change');
  assert.match(secondPush.stderr, /merge-integrity: LOST app\.txt/);
});

test('pre-push allows branch deletion without failing merge-integrity on all-zero local SHA', (t) => {
  const { localDir, git, env, stampCurrentTree } = setupPrePushFixture(t);

  git('checkout', '-q', '-b', 'feat/1GR-2836-delete-me');
  writeFile(path.join(localDir, 'note.txt'), 'hello\n');
  git('add', 'note.txt');
  stampCurrentTree();
  git('commit', '-q', '-m', 'feat: temp branch');

  const pushNew = spawnSync('git', ['push', '-u', 'origin', 'feat/1GR-2836-delete-me'], {
    cwd: localDir,
    env,
    encoding: 'utf8',
  });
  assert.equal(pushNew.status, 0, `${pushNew.stdout}\n${pushNew.stderr}`);

  const deletePush = spawnSync('git', ['push', 'origin', ':feat/1GR-2836-delete-me'], {
    cwd: localDir,
    env,
    encoding: 'utf8',
  });
  assert.equal(
    deletePush.status,
    0,
    `branch deletion must pass pre-push cleanly:\n${deletePush.stdout}\n${deletePush.stderr}`
  );
});
