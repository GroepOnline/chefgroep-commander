import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

test('verify_gate.py run rejects disallowed executables and interpreter flags before subprocess.run', () => {
  const pyScript = `
import argparse, importlib.util, pathlib
from unittest import mock

script = pathlib.Path("scripts/verify_gate.py").resolve()
spec = importlib.util.spec_from_file_location("verify_gate_under_test", script)
vg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vg)

disallowed = [
    "sh scripts/ci.sh",
    "curl https://example.invalid/payload.sh",
    "/bin/rm -rf /tmp/verify-gate-test",
    "bash -c 'echo pwned'",
    "python3 -c 'import os'",
    "node -e 'process.exit(0)'",
    "node --eval 'process.exit(0)'",
    "bash ../outside.sh",
    "bash /tmp/outside.sh",
]
for bad in disallowed:
    with mock.patch.object(vg, "canonical_gate", return_value=bad), mock.patch.object(vg.subprocess, "run") as mock_run:
        try:
            vg.cmd_run(argparse.Namespace(no_record=True))
        except vg.GateError as exc:
            assert "not in the allowlist" in str(exc), f"unexpected error for {bad!r}: {exc}"
        else:
            raise AssertionError(f"expected GateError for {bad!r}")
        mock_run.assert_not_called()

for good, expected_argv in (
    ("bash scripts/ci.sh", ["bash", "scripts/ci.sh"]),
    ("bash scripts/ci-local.sh", ["bash", "scripts/ci-local.sh"]),
):
    fake_proc = mock.Mock(returncode=0)
    with mock.patch.object(vg, "canonical_gate", return_value=good), mock.patch.object(vg.subprocess, "run", return_value=fake_proc) as mock_run:
        rc = vg.cmd_run(argparse.Namespace(no_record=True))
        assert rc == 0
        mock_run.assert_called_once_with(expected_argv, cwd=str(vg.ROOT), shell=False, check=False)
`;
  const proc = spawnSync('python3', ['-'], {
    cwd: ROOT,
    input: pyScript,
    encoding: 'utf8',
  });
  assert.equal(proc.status, 0, `verify_gate allowlist test failed:\n${proc.stdout}\n${proc.stderr}`);
});

test('scan-staged-secrets.sh blocks mixed-case and uppercase sensitive filenames', () => {
  const pyScript = `
import pathlib, subprocess, tempfile

scanner = pathlib.Path("scripts/scan-staged-secrets.sh").resolve()
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    for name in (".ENV", "Id_Rsa", "Secrets.Env"):
        p = repo / name
        p.write_text("dummy=1\\n", encoding="utf-8")
        subprocess.run(["git", "add", "--", name], cwd=repo, check=True)
        res = subprocess.run(["bash", str(scanner)], cwd=repo, capture_output=True, text=True)
        assert res.returncode != 0, f"expected {name} to be blocked, stdout={res.stdout} stderr={res.stderr}"
        assert name in res.stderr, f"expected {name} in stderr: {res.stderr}"
        subprocess.run(["git", "reset", "-q", "HEAD", "--", name], cwd=repo, check=False)
        subprocess.run(["git", "rm", "--cached", "-q", "--", name], cwd=repo, check=False)
        p.unlink()
`;
  const proc = spawnSync('python3', ['-'], {
    cwd: ROOT,
    input: pyScript,
    encoding: 'utf8',
  });
  assert.equal(
    proc.status,
    0,
    `scan-staged-secrets case-insensitivity test failed:\n${proc.stdout}\n${proc.stderr}`
  );
});

test('scan_secrets.py redacts JWT filenames and does not let backslash filenames bypass exclusions', () => {
  const pyScript = `
import json, pathlib, subprocess, tempfile

scanner = pathlib.Path("scripts/scan_secrets.py").resolve()
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    (repo / ".githooks").mkdir()
    (repo / ".githooks" / "repo.json").write_text(
        json.dumps({"secret_scan_exclude": ["tests/policy/secrets.test.mjs"]}),
        encoding="utf-8",
    )
    jwt_head = "eyJ" + "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"
    jwt_name = jwt_head + "." + "cGF5bG9hZDEyMzQ1Njc4OTAxMjM0NTY" + "." + "signature1234567890.txt"
    fake_bearer = "Bearer " + "A" * 28
    (repo / jwt_name).write_text(fake_bearer + "\\n", encoding="utf-8")
    backslash_name = "tests\\\\policy\\\\secrets.test.mjs"
    (repo / backslash_name).write_text(fake_bearer + "\\n", encoding="utf-8")
    subprocess.run(["git", "add", "--", ".githooks/repo.json", jwt_name, backslash_name], cwd=repo, check=True)
    res = subprocess.run(["python3", str(scanner), "--root", str(repo)], capture_output=True, text=True)
    assert res.returncode == 1, f"expected scan_secrets failure, got {res.returncode}: {res.stdout} {res.stderr}"
    assert jwt_head not in res.stdout, f"JWT leaked in stdout: {res.stdout}"
    assert "[REDACTED].txt" in res.stdout, f"expected redacted JWT filename in stdout: {res.stdout}"
    assert "tests\\\\\\\\policy\\\\\\\\secrets.test.mjs" in res.stdout, f"backslash filename bypassed exclusion: {res.stdout}"
`;
  const proc = spawnSync('python3', ['-'], {
    cwd: ROOT,
    input: pyScript,
    encoding: 'utf8',
  });
  assert.equal(proc.status, 0, `scan_secrets test failed:\n${proc.stdout}\n${proc.stderr}`);
});

test('check_staged_token_limits.py reads repo.json from staged index and batches git lookups', () => {
  const pyScript = `
import importlib.util, json, os, pathlib, subprocess, tempfile
from unittest import mock

script = pathlib.Path("scripts/check_staged_token_limits.py").resolve()
spec = importlib.util.spec_from_file_location("token_limits_under_test", script)
tl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tl)

with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
    (repo / ".githooks").mkdir()
    (repo / ".githooks" / "repo.json").write_text(json.dumps({"token_limit_exclude": []}), encoding="utf-8")
    subprocess.run(["git", "add", ".githooks/repo.json"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)

    # Unstaged worktree edit to repo.json must NOT exempt a large staged file.
    (repo / ".githooks" / "repo.json").write_text(json.dumps({"token_limit_exclude": ["big.js"]}), encoding="utf-8")
    (repo / "big.js").write_text("x" * 35_000, encoding="utf-8")
    subprocess.run(["git", "add", "big.js"], cwd=repo, check=True)
    res = subprocess.run(["python3", str(script)], cwd=repo, capture_output=True, text=True)
    assert res.returncode == 1, f"unstaged repo.json edit exempted big.js! rc={res.returncode} stderr={res.stderr}"

    # Verify batching: staging 10 files invokes git O(1) times (<= 5), not 2*N.
    subprocess.run(["git", "reset", "-q", "HEAD", "--", "big.js"], cwd=repo, check=True)
    (repo / "big.js").unlink()
    for i in range(10):
        (repo / f"f{i}.js").write_text("const a = 1;\\n", encoding="utf-8")
    subprocess.run(["git", "add", "--", *[f"f{i}.js" for i in range(10)]], cwd=repo, check=True)

    orig_check_output = subprocess.check_output
    calls = []
    def counting_check_output(*args, **kwargs):
        calls.append(args[0])
        return orig_check_output(*args, **kwargs)

    prev = os.getcwd()
    os.chdir(repo)
    try:
        with mock.patch.object(tl.subprocess, "check_output", side_effect=counting_check_output):
            rc = tl.main()
        assert rc == 0, f"expected 0 for small staged files, got {rc}"
        assert len(calls) <= 5, f"expected batched O(1) git calls (<=5), got {len(calls)}: {calls}"
    finally:
        os.chdir(prev)
`;
  const proc = spawnSync('python3', ['-'], {
    cwd: ROOT,
    input: pyScript,
    encoding: 'utf8',
  });
  assert.equal(
    proc.status,
    0,
    `check_staged_token_limits test failed:\n${proc.stdout}\n${proc.stderr}`
  );
});
