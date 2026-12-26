import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, '.husky/pre-commit');
const PREPUSH = path.join(ROOT, '.husky/pre-push');

test('tracked husky hooks carry executable Git index mode 100755', () => {
  const output = execFileSync(
    'git',
    ['ls-files', '--stage', '.husky/pre-commit', '.husky/pre-push'],
    { cwd: ROOT, encoding: 'utf8' }
  )
    .trim()
    .split('\n')
    .filter(Boolean);

  assert.equal(output.length, 2, 'both pre-commit and pre-push must be tracked in Git');
  for (const line of output) {
    assert.match(line, /^100755\s+[0-9a-f]{40}\s+0\t\.husky\/pre-(commit|push)$/, line);
  }
});

test('pre-commit enforces staged whitespace and secret checks and clears Git env before repo-mutating checks', () => {
  const hook = fs.readFileSync(HOOK, 'utf8');
  const lintStaged = hook.indexOf('npx lint-staged');
  const nativeGuard = hook.indexOf('node scripts/check-commanderd-staging.mjs');
  const stagingGuard = hook.indexOf('node scripts/check-graph-staging.mjs');
  const generate = hook.indexOf('node scripts/generate-agent-graph.mjs\n');
  const stageOutputs = hook.indexOf('git add -- docs/graph/agent-graph.json');
  const diffCheck = hook.indexOf('git diff --cached --check');
  const gitleaksCheck = hook.indexOf('gitleaks git --staged --no-banner --redact --exit-code 1');
  const clearGitEnv = hook.indexOf('unset $(git rev-parse --local-env-vars)');
  const hygiene = hook.indexOf('node scripts/ci/check-repo-hygiene.mjs');
  const typecheck = hook.indexOf('npm run typecheck');
  const tests = hook.indexOf('npm run test');

  assert.ok(lintStaged >= 0, 'lint-staged remains the first staged-file gate');
  assert.ok(
    nativeGuard > lintStaged && nativeGuard < stagingGuard,
    'native evidence uses the formatted commit index'
  );
  assert.ok(
    clearGitEnv > nativeGuard,
    'native evidence keeps Git temporary-index environment until checked'
  );
  assert.ok(stagingGuard > lintStaged, 'staging contract runs after formatting, before generation');
  assert.ok(generate > stagingGuard, 'outputs regenerate only on a consistent index/worktree pair');
  assert.ok(stageOutputs > generate, 'known generated paths are staged after regeneration');
  assert.ok(
    diffCheck > stageOutputs && diffCheck < clearGitEnv,
    'staged whitespace check runs against the final commit index before clearing Git env'
  );
  assert.ok(
    gitleaksCheck > diffCheck && gitleaksCheck < clearGitEnv,
    'staged gitleaks secret scan runs against the final commit index before clearing Git env'
  );
  const missingGitleaksGuard =
    /if\s+!\s+command -v gitleaks\s+>\/dev\/null 2>&1;\s+then[\s\S]*?scripts\/ci\/install-ci-tool\.sh gitleaks[\s\S]*?exit 1\s*\nfi/.exec(
      hook
    );
  assert.ok(
    missingGitleaksGuard,
    'missing gitleaks must fail closed (exit 1) with pinned installer guidance'
  );
  assert.ok(
    missingGitleaksGuard.index > diffCheck && missingGitleaksGuard.index < gitleaksCheck,
    'missing-gitleaks fail-closed guard runs after staged whitespace check and before gitleaks scan'
  );
  assert.ok(clearGitEnv > lintStaged, 'Git hook-local env is cleared after staged index checks');
  assert.ok(hygiene > clearGitEnv, 'hygiene runs with repository-local Git env cleared');
  assert.ok(typecheck > hygiene, 'typecheck runs after hygiene with Git env cleared');
  assert.equal(tests, -1, 'full test suite moved to .husky/pre-push, not the commit hook');
});

test('pre-push clears repository-local Git environment before invoking shared ci-local gate', () => {
  const hook = fs.readFileSync(PREPUSH, 'utf8');
  const clearGitEnv = hook.indexOf('unset $(git rev-parse --local-env-vars)');
  const ciLocal = hook.indexOf('node scripts/ci-local.mjs --profile prepush');

  assert.ok(clearGitEnv >= 0, 'pre-push clears Git hook-local env before checks');
  assert.ok(ciLocal > clearGitEnv, 'ci-local.mjs runs only after Git env isolation');
});

test('pre-push, package.json, and CI workflows share the fail-closed ci-local gate', () => {
  const hook = fs.readFileSync(PREPUSH, 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/ci-local.mjs'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');

  assert.equal(pkg.scripts['ci:local'], 'node scripts/ci-local.mjs');
  assert.match(hook, /^node scripts\/ci-local\.mjs --profile prepush$/m);
  assert.match(gate, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
  assert.match(ci, /node scripts\/ci-local\.mjs --profile quality/);
  assert.match(ci, /node scripts\/ci-local\.mjs --profile security/);
  assert.doesNotMatch(hook, /^npm run lint$/m, 'avoid running the same lint gate twice');
  assert.equal(hook.includes('npm test'), false);
  assert.equal(hook.includes('npm run typecheck'), false);
});
