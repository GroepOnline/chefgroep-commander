import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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

test('verify_gate.sh clears repository-local Git environment before the mirrored CI classes and stamps', () => {
  const wrapper = fs.readFileSync(path.join(ROOT, 'scripts/verify_gate.sh'), 'utf8');
  const gateCmd = wrapper.indexOf('\nGATE_CMD=(node scripts/prepush.mjs)\n');
  const gateLabel = wrapper.indexOf('\nGATE_LABEL="${GATE_CMD[*]}"\n');
  const clearGitEnv = wrapper.indexOf('\nunset GIT_DIR');
  const prepush = wrapper.indexOf('\n"${GATE_CMD[@]}"\n');
  const record = wrapper.indexOf('verify_gate.py" record --gate "$GATE_LABEL"');

  assert.ok(gateCmd >= 0, 'verify_gate.sh defines canonical GATE_CMD=(node scripts/prepush.mjs)');
  assert.ok(gateLabel > gateCmd, 'verify_gate.sh derives GATE_LABEL from GATE_CMD');
  assert.ok(clearGitEnv >= 0, 'verify_gate.sh clears Git hook-local env before checks');
  assert.ok(prepush > clearGitEnv, 'prepush.mjs runs only after Git env isolation');
  assert.ok(record > prepush, 'verify_gate.py record runs only after prepush.mjs succeeds');
});

test('pre-push verifies tree stamps via verify_gate.py while prepush.mjs runs CI lint once', () => {
  const hook = fs.readFileSync(PREPUSH, 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.verify-gate.json'), 'utf8'));
  const wrapper = fs.readFileSync(path.join(ROOT, manifest.wrapper), 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/prepush.mjs'), 'utf8');
  assert.match(hook, /verify_gate\.py"\s+check\s+--remote-url\s+"\$2"/);
  assert.equal(manifest.canonical_gate, 'node scripts/prepush.mjs');
  assert.equal(manifest.wrapper, 'scripts/verify_gate.sh');
  assert.match(wrapper, /^GATE_CMD=\(node scripts\/prepush\.mjs\)$/m);
  assert.match(wrapper, /^"\$\{GATE_CMD\[@\]\}"$/m);
  assert.match(wrapper, /verify_gate\.py"\s+record\s+--gate\s+"\$GATE_LABEL"/);
  assert.match(gate, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
  assert.doesNotMatch(hook, /^npm run lint$/m, 'avoid running the same lint gate twice');
  assert.doesNotMatch(hook, /\bnpm\s+(?:run\s+)?test\b/);
  assert.equal(hook.includes('npm run typecheck'), false);
});

test('verify_gate._create_exclusive_lock wraps non-FileExistsError OSError in GateError', () => {
  const script = `
import importlib.util
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("verify_gate", Path("scripts/verify_gate.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

lock_path = Path("/tmp/unwritable-dir/chef-verify-gate.json.lock")

with mock.patch.object(mod.os, "open", side_effect=FileExistsError("exists")):
    assert mod._create_exclusive_lock(lock_path, "tok") is None

err = PermissionError(13, "Permission denied", str(lock_path))
with mock.patch.object(mod.os, "open", side_effect=err):
    try:
        mod._create_exclusive_lock(lock_path, "tok")
    except mod.GateError as exc:
        assert "could not create lock" in str(exc), str(exc)
        assert str(lock_path) in str(exc), str(exc)
        assert exc.__cause__ is err
    else:
        raise AssertionError("expected GateError when os.open raises PermissionError")
`;
  execFileSync('python3', ['-B', '-c', script], { cwd: ROOT, stdio: 'pipe' });
});
