import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, '.husky/pre-commit');

test('pre-commit clears repository-local Git environment before repo-mutating tests', () => {
  const hook = fs.readFileSync(HOOK, 'utf8');
  const lintStaged = hook.indexOf('npx lint-staged');
  const clearGitEnv = hook.indexOf('unset $(git rev-parse --local-env-vars)');
  const typecheck = hook.indexOf('npm run typecheck');
  const tests = hook.indexOf('npm run test');

  assert.ok(lintStaged >= 0, 'lint-staged remains the first staged-file gate');
  assert.ok(clearGitEnv > lintStaged, 'Git hook-local env is cleared after lint-staged');
  assert.ok(typecheck > clearGitEnv, 'typecheck runs with repository-local Git env cleared');
  assert.ok(tests > typecheck, 'full tests run only after Git env isolation');
});

test('pre-push runs the CI lint gate and leaves the suite to pre-commit', () => {
  const hook = fs.readFileSync(path.join(ROOT, '.husky/pre-push'), 'utf8');
  assert.match(hook, /^npm run lint$/m);
  assert.equal(hook.includes('npm test'), false);
  assert.equal(hook.includes('npm run typecheck'), false);
});
