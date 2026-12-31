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
    'GIT_PREFIX',
    'CI',
    'CHEF_SKIP_LINEAR_CHECK',
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

test('githooks-kit v2.1.0 manifest wires parity hygiene, Linear linkage, and workflow policy scripts', () => {
  const kit = JSON.parse(fs.readFileSync(path.join(ROOT, '.githooks/kit.json'), 'utf8'));
  assert.equal(kit.version, '2.1.0');
  assert.ok(kit.managed_files['scripts/check_ci_parity_hygiene.py']);
  assert.ok(kit.managed_files['scripts/check-linear-linkage-local.sh']);
  assert.ok(kit.managed_files['scripts/lint_workflow_policy.py']);

  const preCommit = fs.readFileSync(path.join(ROOT, '.githooks/pre-commit'), 'utf8');
  const pcHygieneIdx = preCommit.indexOf('check_ci_parity_hygiene.py" --staged');
  const pcUnsetIdx = preCommit.indexOf('unset GIT_DIR');
  assert.ok(pcHygieneIdx >= 0, 'pre-commit must invoke check_ci_parity_hygiene.py --staged');
  assert.ok(pcUnsetIdx > pcHygieneIdx, 'pre-commit must run staged hygiene before unsetting GIT_INDEX_FILE');

  const prePush = fs.readFileSync(path.join(ROOT, '.githooks/pre-push'), 'utf8');
  const linearIdx = prePush.indexOf('scripts/check-linear-linkage-local.sh');
  const verifyIdx = prePush.indexOf('scripts/verify_gate.py" check');
  assert.ok(linearIdx >= 0, 'pre-push must invoke scripts/check-linear-linkage-local.sh');
  assert.ok(verifyIdx > linearIdx, 'Linear linkage check must run before verify_gate.py check');

  const ciLocal = fs.readFileSync(path.join(ROOT, 'scripts/ci-local.sh'), 'utf8');
  const tokenIdx = ciLocal.indexOf('check_staged_token_limits.py --tracked');
  const hygieneIdx = ciLocal.indexOf('check_ci_parity_hygiene.py --tracked');
  assert.ok(
    ciLocal.includes('lint_workflow_policy.py --check'),
    'ci-local.sh must run scripts/lint_workflow_policy.py --check'
  );
  assert.ok(
    hygieneIdx > tokenIdx,
    'ci-local.sh must run check_ci_parity_hygiene.py --tracked after token limits'
  );
  assert.match(
    ciLocal,
    /GIT_INDEX_FILE="\$commit_index_file"\s+"\$PY"\s+scripts\/check_ci_parity_hygiene\.py --tracked/,
    'ci-local.sh must pass GIT_INDEX_FILE to check_ci_parity_hygiene.py when commit_index_file is set'
  );

  const ciWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const wfTokenIdx = ciWorkflow.indexOf('python3 scripts/check_staged_token_limits.py --tracked');
  const wfHygieneIdx = ciWorkflow.indexOf('python3 scripts/check_ci_parity_hygiene.py --tracked');
  assert.ok(wfTokenIdx >= 0, 'ci.yml must run check_staged_token_limits.py --tracked');
  assert.ok(
    wfHygieneIdx > wfTokenIdx,
    'ci.yml must run check_ci_parity_hygiene.py --tracked after token limits'
  );
  assert.ok(
    ciWorkflow.includes('python3 scripts/lint_workflow_policy.py --check'),
    'ci.yml must run python3 scripts/lint_workflow_policy.py --check'
  );
});

test('check_ci_parity_hygiene.py --tracked passes clean on the repository', () => {
  const res = spawnSync('python3', ['scripts/check_ci_parity_hygiene.py', '--tracked'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
});

test('check-linear-linkage-local.sh enforces 1GR-* branch/commit linkage and blocks CI bypass', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linear-linkage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = cleanGitEnv();
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
  fs.writeFileSync(path.join(dir, 'README.md'), 'init\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'chore: init');

  const script = path.join(ROOT, 'scripts/check-linear-linkage-local.sh');

  // Branch without 1GR-* key or LINEAR-EXEMPT must fail.
  git('checkout', '-q', '-b', 'feat/no-ticket');
  const failRes = spawnSync('bash', [script], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(failRes.status, 1);
  assert.match(failRes.stderr, /missing Linear issue reference/);

  // CHEF_SKIP_LINEAR_CHECK=1 is forbidden when CI=true.
  const ciBypass = spawnSync('bash', [script], {
    cwd: dir,
    env: cleanGitEnv({ CHEF_SKIP_LINEAR_CHECK: '1', CI: 'true' }),
    encoding: 'utf8',
  });
  assert.equal(ciBypass.status, 1);
  assert.match(ciBypass.stderr, /forbidden when CI=true/);

  // Local bypass works outside CI.
  const localBypass = spawnSync('bash', [script], {
    cwd: dir,
    env: cleanGitEnv({ CHEF_SKIP_LINEAR_CHECK: '1' }),
    encoding: 'utf8',
  });
  assert.equal(localBypass.status, 0, localBypass.stderr);

  // Branch with 1GR-* key passes.
  git('checkout', '-q', '-b', 'feat/1GR-2836-test');
  const okRes = spawnSync('bash', [script], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(okRes.status, 0, okRes.stderr);
});
