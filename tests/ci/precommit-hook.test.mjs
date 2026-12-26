import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, '.githooks/pre-commit');
const LOCAL_HOOK = path.join(ROOT, '.githooks/pre-commit.local.sh');
const POST_HOOK = path.join(ROOT, '.githooks/pre-commit.post.sh');
const PREPUSH = path.join(ROOT, '.githooks/pre-push');
const COMMIT_MSG = path.join(ROOT, '.githooks/commit-msg');

test('pre-commit preserves local staging checks, secret/whitespace/token gates, and GIT_* isolation', () => {
  const hook = fs.readFileSync(HOOK, 'utf8');
  const local = fs.readFileSync(LOCAL_HOOK, 'utf8');
  const post = fs.readFileSync(POST_HOOK, 'utf8');

  const lintStaged = local.indexOf('npx lint-staged');
  const nativeGuard = local.indexOf('node scripts/check-commanderd-staging.mjs');
  const stagingGuard = local.indexOf('node scripts/check-graph-staging.mjs');
  const generate = local.indexOf('node scripts/generate-agent-graph.mjs\n');
  const stageOutputs = local.indexOf('git add -- docs/graph/agent-graph.json');

  assert.ok(lintStaged >= 0, 'lint-staged remains the first staged-file gate');
  assert.ok(
    nativeGuard > lintStaged && nativeGuard < stagingGuard,
    'native evidence uses the formatted commit index'
  );
  assert.ok(stagingGuard > lintStaged, 'staging contract runs after formatting, before generation');
  assert.ok(generate > stagingGuard, 'outputs regenerate only on a consistent index/worktree pair');
  assert.ok(stageOutputs > generate, 'known generated paths are staged after regeneration');

  const localStep = hook.indexOf('pre-commit.local.sh');
  const secretScan = hook.indexOf('scan-staged-secrets.sh');
  const whitespace = hook.indexOf('git diff --cached --check');
  const tokenLimit = hook.indexOf('check_staged_token_limits.py');
  const clearGitEnv = hook.indexOf('unset GIT_DIR');
  const postStep = hook.indexOf('pre-commit.post.sh');
  const recordStamp = hook.indexOf('verify_gate.py" record');

  assert.ok(localStep >= 0 && secretScan > localStep, 'secret scan runs after local staging hook');
  assert.ok(whitespace > secretScan, 'whitespace check runs on final staged index');
  assert.ok(tokenLimit > whitespace, 'token-limit check runs on final staged index');
  assert.ok(clearGitEnv > tokenLimit, 'Git hook-local env is cleared after staged-index checks');
  assert.ok(postStep > clearGitEnv, 'post-stage checks run with repository-local Git env cleared');
  assert.ok(recordStamp > postStep, 'verify_gate.py stamps the exact staged tree after gate');

  assert.ok(post.includes('node scripts/ci/check-repo-hygiene.mjs'));
  assert.ok(post.includes('npm run typecheck'));
});

test('pre-push verifies tree stamps via verify_gate.py and commit-msg checks conventional commits', () => {
  const pushHook = fs.readFileSync(PREPUSH, 'utf8');
  const commitMsgHook = fs.readFileSync(COMMIT_MSG, 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/prepush.mjs'), 'utf8');

  assert.match(pushHook, /verify_gate\.py" check --remote-url "\$2"/);
  assert.match(commitMsgHook, /check-conventional-commit\.sh/);
  assert.match(gate, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
});
