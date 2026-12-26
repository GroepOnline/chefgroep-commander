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

test('pre-push verifies tree stamps via verify_gate.py while prepush.mjs, package.json, and CI share ci-local', () => {
  const hook = fs.readFileSync(PREPUSH, 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.verify-gate.json'), 'utf8'));
  const wrapper = fs.readFileSync(path.join(ROOT, manifest.wrapper), 'utf8');
  const prepush = fs.readFileSync(path.join(ROOT, 'scripts/prepush.mjs'), 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/ci-local.mjs'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');

  assert.match(hook, /verify_gate\.py"\s+check\s+--remote-url\s+"\$2"/);
  assert.equal(manifest.canonical_gate, 'node scripts/prepush.mjs');
  assert.equal(manifest.wrapper, 'scripts/verify_gate.sh');
  assert.match(wrapper, /^GATE_CMD=\(node scripts\/prepush\.mjs\)$/m);
  assert.match(wrapper, /^"\$\{GATE_CMD\[@\]\}"$/m);
  assert.match(wrapper, /verify_gate\.py"\s+record\s+--gate\s+"\$GATE_LABEL"/);
  assert.equal(pkg.scripts['ci:local'], 'node scripts/ci-local.mjs');
  assert.match(prepush, /runCiLocal\(\{\s*profile:\s*'prepush',\s*argv\s*\}\)/);
  assert.match(gate, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
  assert.match(ci, /node scripts\/ci-local\.mjs --profile quality/);
  assert.match(ci, /node scripts\/ci-local\.mjs --profile security/);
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
