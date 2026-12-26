import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, '.husky/pre-commit');
const PREPUSH = path.join(ROOT, '.husky/pre-push');

test('pre-commit clears repository-local Git environment before repo-mutating tests', () => {
  const hook = fs.readFileSync(HOOK, 'utf8');
  const lintStaged = hook.indexOf('npx lint-staged');
  const nativeGuard = hook.indexOf('node scripts/check-commanderd-staging.mjs');
  const stagingGuard = hook.indexOf('node scripts/check-graph-staging.mjs');
  const generate = hook.indexOf('node scripts/generate-agent-graph.mjs\n');
  const stageOutputs = hook.indexOf('git add -- docs/graph/agent-graph.json');
  const secretScan = hook.indexOf('node scripts/ci/check-staged-secrets.mjs');
  const whitespaceCheck = hook.indexOf('git diff --cached --check');
  const clearGitEnv = hook.indexOf('unset $(git rev-parse --local-env-vars)');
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
    secretScan > stageOutputs && secretScan < clearGitEnv,
    'staged secret scan runs on final commit index before clearing Git local env'
  );
  assert.ok(
    whitespaceCheck > stageOutputs && whitespaceCheck < clearGitEnv,
    'git diff --cached --check runs on final commit index before clearing Git local env'
  );
  assert.ok(clearGitEnv > lintStaged, 'Git hook-local env is cleared after lint-staged');
  assert.ok(typecheck > clearGitEnv, 'typecheck runs with repository-local Git env cleared');
  assert.equal(tests, -1, 'full test suite moved to .husky/pre-push, not the commit hook');
});

test('husky hooks are executable and ci-local/prepare scripts are wired in package.json', () => {
  for (const hookPath of [HOOK, PREPUSH]) {
    const mode = fs.statSync(hookPath).mode;
    assert.ok((mode & 0o111) !== 0, `${path.relative(ROOT, hookPath)} must be executable`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.prepare, 'husky');
  assert.equal(pkg.scripts['ci-local'], 'node scripts/prepush.mjs');
});

test('pre-push clears repository-local Git environment before the mirrored CI classes', () => {
  const hook = fs.readFileSync(PREPUSH, 'utf8');
  const clearGitEnv = hook.indexOf('unset $(git rev-parse --local-env-vars)');
  const prepush = hook.indexOf('node scripts/prepush.mjs');

  assert.ok(clearGitEnv >= 0, 'pre-push clears Git hook-local env before checks');
  assert.ok(prepush > clearGitEnv, 'prepush.mjs runs only after Git env isolation');
});

test('pre-push runs CI lint once through the fail-closed prepush gate', () => {
  const hook = fs.readFileSync(path.join(ROOT, '.husky/pre-push'), 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/prepush.mjs'), 'utf8');
  assert.match(hook, /^node scripts\/prepush\.mjs$/m);
  assert.match(gate, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
  assert.doesNotMatch(hook, /^npm run lint$/m, 'avoid running the same lint gate twice');
  assert.equal(hook.includes('npm test'), false);
  assert.equal(hook.includes('npm run typecheck'), false);
});
