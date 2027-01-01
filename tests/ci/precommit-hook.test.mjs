import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
  const verifyHooks = local.indexOf('chefgroep-staged-gates.mjs" verify-hooks');

  assert.ok(lintStaged >= 0, 'lint-staged remains the first staged-file gate');
  assert.ok(
    nativeGuard > lintStaged && nativeGuard < stagingGuard,
    'native evidence uses the formatted commit index'
  );
  assert.ok(stagingGuard > lintStaged, 'staging contract runs after formatting, before generation');
  assert.ok(generate > stagingGuard, 'outputs regenerate only on a consistent index/worktree pair');
  assert.ok(stageOutputs > generate, 'known generated paths are staged after regeneration');
  assert.ok(
    verifyHooks > stageOutputs,
    'pre-commit.local.sh verifies staged-gates hook wiring after staging generated outputs'
  );
  assert.equal(
    local.includes('scripts/ci/check-staged-secrets.mjs'),
    false,
    'pre-commit.local.sh must not duplicate staged secret scanning run by .githooks/pre-commit'
  );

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
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.verify-gate.json'), 'utf8'));
  const wrapper = fs.readFileSync(path.join(ROOT, manifest.wrapper), 'utf8');
  const ciLocalSh = fs.readFileSync(path.join(ROOT, 'scripts/ci-local.sh'), 'utf8');
  const ciLocal = fs.readFileSync(path.join(ROOT, 'scripts/ci-local.mjs'), 'utf8');
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');

  assert.match(pushHook, /verify_gate\.py"\s+check\s+--remote-url\s+"\$2"/);
  assert.match(commitMsgHook, /check-conventional-commit\.sh/);
  assert.equal(manifest.canonical_gate, 'bash scripts/ci-local.sh');
  assert.equal(manifest.hook_dir, '.githooks');
  assert.equal(manifest.wrapper, 'scripts/verify_gate.sh');
  assert.match(wrapper, /^GATE_CMD=\(bash scripts\/ci-local\.sh\)$/m);
  assert.match(wrapper, /^"\$\{GATE_CMD\[@\]\}"$/m);
  assert.match(wrapper, /verify_gate\.py"\s+record\s+--gate\s+"\$GATE_LABEL"/);
  assert.match(ciLocalSh, /^ci_local_args=\(--profile full\)\s*$/m);
  assert.match(ciLocalSh, /^node scripts\/ci-local\.mjs "\$\{ci_local_args\[@\]\}"\s*$/m);
  assert.doesNotMatch(ciLocalSh, /scripts\/prepush\.mjs/);
  assert.match(ciLocal, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
  assert.doesNotMatch(ciLocal, /ci-local-stamp\.json/);
  assert.match(ci, /node scripts\/ci-local\.mjs --profile quality/);
  assert.match(ci, /node scripts\/ci-local\.mjs --profile security/);
  assert.doesNotMatch(pushHook, /^npm run lint$/m, 'avoid running the same lint gate twice');
  assert.doesNotMatch(pushHook, /\bnpm\s+(?:run\s+)?test\b/);
  assert.equal(pushHook.includes('npm run typecheck'), false);
});

test('githooks are executable and ci-local/prepare scripts are wired in package.json', () => {
  for (const hookPath of [HOOK, LOCAL_HOOK, POST_HOOK, PREPUSH, COMMIT_MSG]) {
    const mode = fs.statSync(hookPath).mode;
    assert.ok((mode & 0o111) !== 0, `${path.relative(ROOT, hookPath)} must be executable`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.prepare, 'bash scripts/install-hooks.sh');
  assert.equal(pkg.scripts['ci-local'], 'bash scripts/ci-local.sh');
  assert.equal(pkg.scripts['ci:local'], 'node scripts/ci-local.mjs --profile full');
  assert.equal(pkg.scripts.prepush, 'bash scripts/ci-local.sh');
});

test('verify_gate.sh clears repository-local Git environment before the mirrored CI classes and stamps', () => {
  const wrapper = fs.readFileSync(path.join(ROOT, 'scripts/verify_gate.sh'), 'utf8');
  const gateCmd = wrapper.indexOf('\nGATE_CMD=(bash scripts/ci-local.sh)\n');
  const gateLabel = wrapper.indexOf('\nGATE_LABEL="${GATE_CMD[*]}"\n');
  const clearGitEnv = wrapper.indexOf('\nunset GIT_DIR');
  const runGate = wrapper.indexOf('\n"${GATE_CMD[@]}"\n');
  const record = wrapper.indexOf('verify_gate.py" record --gate "$GATE_LABEL"');

  assert.ok(gateCmd >= 0, 'verify_gate.sh defines canonical GATE_CMD=(bash scripts/ci-local.sh)');
  assert.ok(gateLabel > gateCmd, 'verify_gate.sh derives GATE_LABEL from GATE_CMD');
  assert.ok(clearGitEnv >= 0, 'verify_gate.sh clears Git hook-local env before checks');
  assert.ok(runGate > clearGitEnv, 'canonical gate runs only after Git env isolation');
  assert.ok(record > runGate, 'verify_gate.py record runs only after canonical gate succeeds');
});

const PY_HELPERS = `
import argparse, hashlib, importlib.util, io, json, os, pathlib, shutil, subprocess, sys, tempfile
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

KIT_FILES = (
    ".githooks/pre-commit", ".githooks/pre-push", ".githooks/commit-msg",
    ".githooks/kit.json", ".githooks/repo.json", ".verify-gate.json",
    "scripts/verify_gate.sh", "scripts/verify_gate.py", "scripts/install-hooks.sh",
    "scripts/scan-staged-secrets.sh", "scripts/scan_secrets.py",
    "scripts/check-conventional-commit.sh", "scripts/check_staged_token_limits.py",
    "scripts/check_ci_parity_hygiene.py", "scripts/check-linear-linkage-local.sh",
    "scripts/lint_workflow_policy.py", "scripts/ci-local.sh", ".github/workflows/ci.yml",
    ".github/workflows/verify-githooks-kit.yml",
    ".github/workflows/conventional-commit.yml",
)
EXEC_FILES = (
    ".githooks/pre-commit", ".githooks/pre-push", ".githooks/commit-msg",
    "scripts/verify_gate.sh", "scripts/verify_gate.py", "scripts/install-hooks.sh",
    "scripts/scan-staged-secrets.sh", "scripts/check-conventional-commit.sh",
    "scripts/check_ci_parity_hygiene.py", "scripts/check-linear-linkage-local.sh",
)

def load_mod(name, rel):
    spec = importlib.util.spec_from_file_location(name, pathlib.Path(rel).resolve())
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

def no_gitleaks_env(tmp):
    env = dict(os.environ)
    if shutil.which("gitleaks"):
        shim = pathlib.Path(tmp) / "bin"
        shim.mkdir(exist_ok=True)
        for tool in ("bash", "git", "awk", "grep", "sed"):
            found = shutil.which(tool)
            assert found, f"missing required tool: {tool}"
            link = shim / tool
            if not link.exists():
                link.symlink_to(found)
        env["PATH"] = str(shim)
    return env

def stage_kit_fixture(troot, managed_rel, content):
    repo_root = pathlib.Path.cwd()
    subprocess.run(["git", "init", "-q"], cwd=troot, check=True)
    for rel in KIT_FILES:
        dst = troot / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(repo_root / rel, dst)
    target = troot / managed_rel
    target.write_text(content, encoding="utf-8")
    target.chmod(0o755)
    kit_path = troot / ".githooks" / "kit.json"
    kit = json.loads(kit_path.read_text(encoding="utf-8"))
    kit["managed_files"][managed_rel] = hashlib.sha256(content.encode("utf-8")).hexdigest()
    kit_path.write_text(f"{json.dumps(kit, indent=2)}\\n", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=troot, check=True)
    for exec_rel in EXEC_FILES:
        subprocess.run(["git", "update-index", "--chmod=+x", exec_rel], cwd=troot, check=True)
`;

function runPy(label, body) {
  const proc = spawnSync('python3', ['-'], {
    cwd: ROOT,
    input: `${PY_HELPERS}\n${body}`,
    encoding: 'utf8',
  });
  assert.equal(proc.status, 0, `${label} failed:\n${proc.stdout}\n${proc.stderr}`);
}

test('verify_gate.py run rejects disallowed executables and interpreter flags before subprocess.run', () => {
  runPy(
    'verify_gate allowlist test',
    `
vg = load_mod("verify_gate_under_test", "scripts/verify_gate.py")
disallowed = [
    "sh scripts/ci.sh", "curl https://example.invalid/payload.sh",
    "/bin/rm -rf /tmp/verify-gate-test", "bash -c 'echo pwned'",
    "python3 -c 'import os'", "node -e 'process.exit(0)'",
    "node --eval 'process.exit(0)'", "bash ../outside.sh", "bash /tmp/outside.sh",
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
        assert vg.cmd_run(argparse.Namespace(no_record=True)) == 0
        mock_run.assert_called_once_with(expected_argv, cwd=str(vg.ROOT), shell=False, check=False)
`
  );
});

test('scan-staged-secrets.sh blocks mixed-case and uppercase sensitive filenames', () => {
  runPy(
    'scan-staged-secrets case-insensitivity test',
    `
scanner = pathlib.Path("scripts/scan-staged-secrets.sh").resolve()
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    for name in (".ENV", "Id_Rsa", "Secrets.Env"):
        p = repo / name
        p.write_text("dummy=1\\n", encoding="utf-8")
        subprocess.run(["git", "add", "--", name], cwd=repo, check=True)
        res = subprocess.run(["bash", str(scanner)], cwd=repo, capture_output=True, text=True)
        assert res.returncode != 0 and name in res.stderr, f"expected {name} blocked: {res.stdout}{res.stderr}"
        subprocess.run(["git", "reset", "-q", "HEAD", "--", name], cwd=repo, check=False)
        subprocess.run(["git", "rm", "--cached", "-q", "--", name], cwd=repo, check=False)
        p.unlink()
`
  );
});

test('scan_secrets.py redacts JWT filenames and does not let backslash filenames bypass exclusions', () => {
  runPy(
    'scan_secrets test',
    `
scanner = pathlib.Path("scripts/scan_secrets.py").resolve()
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    (repo / ".githooks").mkdir()
    (repo / ".githooks" / "repo.json").write_text(
        json.dumps({"secret_scan_exclude": ["tests/policy/secrets.test.mjs"]}), encoding="utf-8"
    )
    jwt_head = "".join(("eyJ", "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"))
    jwt_name = f"{jwt_head}.cGF5bG9hZDEyMzQ1Njc4OTAxMjM0NTY.signature1234567890.txt"
    fake_bearer = f"Bearer {'A' * 28}\\n"
    (repo / jwt_name).write_text(fake_bearer, encoding="utf-8")
    backslash_name = "tests\\\\policy\\\\secrets.test.mjs"
    (repo / backslash_name).write_text(fake_bearer, encoding="utf-8")
    subprocess.run(["git", "add", "--", ".githooks/repo.json", jwt_name, backslash_name], cwd=repo, check=True)
    res = subprocess.run(["python3", str(scanner), "--root", str(repo)], capture_output=True, text=True)
    assert res.returncode == 1, f"expected failure: {res.stdout}{res.stderr}"
    assert jwt_head not in res.stdout and "[REDACTED].txt" in res.stdout, res.stdout
    assert "tests\\\\\\\\policy\\\\\\\\secrets.test.mjs" in res.stdout, res.stdout
`
  );
});

test('check_staged_token_limits.py reads staged :.githooks/repo.json and batches git lookups', () => {
  runPy(
    'check_staged_token_limits test',
    `
tl = load_mod("token_limits_under_test", "scripts/check_staged_token_limits.py")
script = pathlib.Path("scripts/check_staged_token_limits.py").resolve()
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp)
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
    (repo / ".githooks").mkdir()
    (repo / ".githooks" / "repo.json").write_text(json.dumps({"token_limit_exclude": []}), encoding="utf-8")
    subprocess.run(["git", "add", ".githooks/repo.json"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)

    # Unstaged worktree edit to repo.json must not exempt big.js.
    (repo / ".githooks" / "repo.json").write_text(json.dumps({"token_limit_exclude": ["big.js"]}), encoding="utf-8")
    (repo / "big.js").write_text("x" * 35_000, encoding="utf-8")
    subprocess.run(["git", "add", "big.js"], cwd=repo, check=True)
    res_unstaged = subprocess.run(["python3", str(script)], cwd=repo, capture_output=True, text=True)
    assert res_unstaged.returncode == 1, f"unstaged worktree repo.json exempted big.js: {res_unstaged.stderr}"

    # Staging repo.json alongside big.js applies the staged exclusion immediately.
    subprocess.run(["git", "add", ".githooks/repo.json"], cwd=repo, check=True)
    res_staged = subprocess.run(["python3", str(script)], cwd=repo, capture_output=True, text=True)
    assert res_staged.returncode == 0, f"staged repo.json should exempt big.js: {res_staged.stderr}"

    subprocess.run(["git", "reset", "-q", "HEAD", "--", ".githooks/repo.json", "big.js"], cwd=repo, check=True)
    subprocess.run(["git", "checkout", "-q", "HEAD", "--", ".githooks/repo.json"], cwd=repo, check=True)
    (repo / "big.js").unlink()
    for i in range(10):
        (repo / f"f{i}.js").write_text("const a = 1;\\n", encoding="utf-8")
    subprocess.run(["git", "add", "--", *[f"f{i}.js" for i in range(10)]], cwd=repo, check=True)

    orig_check_output, calls = subprocess.check_output, []
    def counting_check_output(*args, **kwargs):
        calls.append(args[0])
        return orig_check_output(*args, **kwargs)
    prev = os.getcwd()
    os.chdir(repo)
    try:
        with mock.patch.object(tl.subprocess, "check_output", side_effect=counting_check_output):
            assert tl.main() == 0
        assert len(calls) <= 5, f"expected batched O(1) git calls (<=5), got {len(calls)}: {calls}"
    finally:
        os.chdir(prev)
`
  );
});

test('check_staged_token_limits.py bounds git ls-files argv length for many long paths', () => {
  runPy(
    'check_staged_token_limits bounded pathspec test',
    `
tl = load_mod("token_limits_bounded", "scripts/check_staged_token_limits.py")
long_paths = [f"packages/{'deep-nested-segment/' * 6}module_{i:03d}.mjs" for i in range(250)]
assert sum(len(p) + 1 for p in long_paths) > 35_000
seen_cmds = []
def fake_check_output(cmd, input=None, stderr=None):
    seen_cmds.append(cmd)
    batch_paths = cmd[cmd.index("--") + 1 :]
    return b"".join(f"100644 {'a' * 40} 0\\t{p}\\0".encode("utf-8") for p in batch_paths)
with mock.patch.object(tl.subprocess, "check_output", side_effect=fake_check_output):
    oids = tl.staged_blob_ids(long_paths)
assert len(oids) == len(long_paths) and len(seen_cmds) > 1
for cmd in seen_cmds:
    assert sum(len(arg) + 3 for arg in cmd) < 16_000
`
  );
});

test('verify_gate.py self-test fails when pre-push only mentions verify_gate.py check in a comment', () => {
  runPy(
    'verify_gate self-test comment-only pre-push test',
    `
vg = load_mod("verify_gate_self_test", "scripts/verify_gate.py")
with tempfile.TemporaryDirectory() as tmp:
    troot = pathlib.Path(tmp)
    comment_only_push = "#!/usr/bin/env bash\\n# python3 scripts/verify_gate.py check --remote-url \\"$2\\"\\nexit 0\\n"
    stage_kit_fixture(troot, ".githooks/pre-push", comment_only_push)
    err, out = io.StringIO(), io.StringIO()
    with mock.patch.object(vg, "ROOT", troot), redirect_stderr(err), redirect_stdout(out):
        rc = vg.cmd_self_test(argparse.Namespace())
    assert rc == 1 and "pre-push must verify stamps through scripts/verify_gate.py" in err.getvalue(), err.getvalue()
`
  );
});

test('scan-staged-secrets.sh reports exact source-file line numbers and redacts secret filenames without echoing values', () => {
  runPy(
    'scan-staged-secrets line number test',
    `
scanner = pathlib.Path("scripts/scan-staged-secrets.sh").resolve()
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp) / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
    env = no_gitleaks_env(tmp)

    src_dir = repo / "src"
    src_dir.mkdir()
    target = src_dir / "config.js"
    lines = [f"export const line{i} = {i};" for i in range(1, 16)]
    target.write_text("\\n".join(lines) + "\\n", encoding="utf-8")
    subprocess.run(["git", "add", "src/config.js"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)

    fake_secret = f"ghp_{'A' * 36}"
    lines[11] = f"export const token = '{fake_secret}';"
    target.write_text("\\n".join(lines) + "\\n", encoding="utf-8")
    fn_token = f"sk-{'B' * 24}"
    (src_dir / f"leak_{fn_token}.js").write_text(f"const a = 1;\\nconst b = 2;\\nconst k = '{fake_secret}';\\n", encoding="utf-8")

    subprocess.run(["git", "add", "--", "src/config.js", f"src/leak_{fn_token}.js"], cwd=repo, check=True)
    res = subprocess.run(["bash", str(scanner)], cwd=repo, env=env, capture_output=True, text=True)
    assert res.returncode == 1, f"{res.stdout}{res.stderr}"
    assert "src/config.js:12" in res.stderr and "src/leak_[REDACTED].js:3" in res.stderr, res.stderr
    assert fake_secret not in res.stderr and fn_token not in res.stderr, res.stderr
`
  );
});

test('scan_secrets.py uses literal pathspecs, detects identifier-prefixed tokens, and matches PGP PRIVATE KEY BLOCK', () => {
  runPy(
    'scan_secrets synced regression test',
    `
scanner = pathlib.Path("scripts/scan_secrets.py").resolve()
with tempfile.TemporaryDirectory() as work:
    root = pathlib.Path(work)
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    allow_marker = "".join(("allowlist", " secret"))
    pinned = f"sk-{'a' * 24}"
    (root / "tests").mkdir()
    (root / "tests" / "kx.txt").write_text(f"{pinned}  # {allow_marker}:{pinned}\\nAsianPacificRegionalOffice\\n", encoding="utf-8")
    (root / "tests" / "k[x].txt").write_text(f"sk-{'b' * 24}  # {allow_marker}\\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(root), "add", "--", "tests/kx.txt", "tests/k[x].txt"], check=True)
    res = subprocess.run([sys.executable, str(scanner), "--root", work], capture_output=True, text=True)
    assert res.returncode == 1 and "tests/k[x].txt" in res.stdout and "tests/kx.txt" not in res.stdout, res.stdout + res.stderr

for label, value in (
    ("hyphen", f"prefix-ghp_{'N' * 36}"),
    ("letter", "".join(("key", "AKIA", "0123456789ABCDEF"))),
):
    with tempfile.TemporaryDirectory() as work:
        root = pathlib.Path(work)
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        (root / "token.txt").write_text(f"{value}\\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(root), "add", "token.txt"], check=True)
        res = subprocess.run([sys.executable, str(scanner), "--root", work], capture_output=True, text=True)
        assert res.returncode == 1 and "token.txt" in res.stdout, f"{label}: {res.stdout}{res.stderr}"

with tempfile.TemporaryDirectory() as work:
    root = pathlib.Path(work)
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    header_body = "".join(("BEGIN ", "PGP PRIVATE KEY BLOCK"))
    fname = f"{header_body}.asc"
    (root / fname).write_text(f"-----{header_body}-----\\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(root), "add", "--", fname], check=True)
    res = subprocess.run([sys.executable, str(scanner), "--root", work], capture_output=True, text=True)
    assert res.returncode == 1 and "[REDACTED].asc" in res.stdout and header_body not in (res.stdout + res.stderr), res.stdout + res.stderr
`
  );
});

test('scan-staged-secrets.sh requires per-token allowlist marker and verify_gate validates configured ci_script', () => {
  runPy(
    'staged scanner / verify_gate synced regression test',
    `
scanner = pathlib.Path("scripts/scan-staged-secrets.sh").resolve()
allow_marker = "".join(("allowlist", " secret"))
gitleaks_marker = "".join(("gitleaks", ":allow"))
real_token = "".join(("ghp_", "9kLmNpQrStUvWxYz", "1234567890AbCdEfGhIj"))
example_token = "".join(("ghp_example", "9kLmNpQrStUvWxYz", "1234567890AbC"))
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp) / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    env = no_gitleaks_env(tmp)
    (repo / "tests").mkdir()
    tfile = repo / "tests" / "fixture.test.js"
    for marker in (allow_marker, gitleaks_marker):
        tfile.write_text(f"const a = '{example_token}'; // {marker}\\n", encoding="utf-8")
        subprocess.run(["git", "add", "tests/fixture.test.js"], cwd=repo, check=True)
        res = subprocess.run(["bash", str(scanner)], cwd=repo, env=env, capture_output=True, text=True)
        assert res.returncode == 1 and "tests/fixture.test.js:1" in res.stderr and example_token not in res.stderr, res.stderr

    tfile.write_text(f"const a = '{example_token}', b = '{real_token}'; // {allow_marker}:{example_token}\\n", encoding="utf-8")
    subprocess.run(["git", "add", "tests/fixture.test.js"], cwd=repo, check=True)
    res = subprocess.run(["bash", str(scanner)], cwd=repo, env=env, capture_output=True, text=True)
    assert res.returncode == 1 and "tests/fixture.test.js:1" in res.stderr and real_token not in res.stderr, res.stderr

    for marker in (allow_marker, gitleaks_marker):
        tfile.write_text(f"const a = '{example_token}'; // {marker}:{example_token}\\n", encoding="utf-8")
        subprocess.run(["git", "add", "tests/fixture.test.js"], cwd=repo, check=True)
        res = subprocess.run(["bash", str(scanner)], cwd=repo, env=env, capture_output=True, text=True)
        assert res.returncode == 0, res.stdout + res.stderr

vg = load_mod("verify_gate_ci_rel_test", "scripts/verify_gate.py")
with tempfile.TemporaryDirectory() as tmp:
    troot = pathlib.Path(tmp)
    bad_pre_commit = (
        "#!/usr/bin/env bash\\nbash scripts/scan-staged-secrets.sh\\n"
        "git diff --cached --check\\npython3 scripts/check_staged_token_limits.py\\n"
        "bash scripts/ci.sh\\npython3 scripts/verify_gate.py record\\n"
    )
    stage_kit_fixture(troot, ".githooks/pre-commit", bad_pre_commit)
    err, out = io.StringIO(), io.StringIO()
    with mock.patch.object(vg, "ROOT", troot), redirect_stderr(err), redirect_stdout(out):
        rc = vg.cmd_self_test(argparse.Namespace())
    assert rc == 1 and "pre-commit must run the canonical merge-gate (verify_gate.py run --no-record)" in err.getvalue(), err.getvalue()
`
  );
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

test('pre-commit.local.sh always runs hash-verified copied tarball even with tampered node_modules binary', () => {
  const local = fs.readFileSync(LOCAL_HOOK, 'utf8');
  assert.doesNotMatch(local, /node_modules\/\.bin\/chefgroep-staged-gates/);
  assert.match(local, /cp "\$STAGED_GATES_TARBALL" "\$staged_gates_tmp\/staged-gates\.tgz"/);
  assert.match(
    local,
    /verify_tarball_sha256 "\$staged_gates_tmp\/staged-gates\.tgz" "\$STAGED_GATES_SHA256"/
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-hook-sha-'));
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) {
    delete env[k];
  }
  try {
    for (const d of [
      '.githooks',
      'tools/staged-gates',
      'node_modules/.bin',
      'stub-bin',
      'scripts/ci',
      'docs/graph',
      'wiki',
    ]) {
      fs.mkdirSync(path.join(tmp, d), { recursive: true });
    }
    fs.copyFileSync(LOCAL_HOOK, path.join(tmp, '.githooks/pre-commit.local.sh'));
    fs.copyFileSync(path.join(ROOT, '.staged-gates.json'), path.join(tmp, '.staged-gates.json'));
    fs.copyFileSync(
      path.join(ROOT, 'tools/staged-gates/groeponline-staged-gates-1.1.0.tgz'),
      path.join(tmp, 'tools/staged-gates/groeponline-staged-gates-1.1.0.tgz')
    );
    for (const s of [
      'scripts/check-commanderd-staging.mjs',
      'scripts/check-graph-staging.mjs',
      'scripts/generate-agent-graph.mjs',
      'scripts/ci/check-staged-secrets.mjs',
    ]) {
      fs.writeFileSync(path.join(tmp, s), 'process.exit(0);\n');
    }
    for (const g of [
      'docs/graph/agent-graph.json',
      'docs/graph/agent-graph.dot',
      'docs/graph/agent-graph.html',
      'wiki/Agent-Graph.md',
      'wiki/Code-Graph.md',
    ]) {
      fs.writeFileSync(path.join(tmp, g), 'ok\n');
    }
    fs.writeFileSync(path.join(tmp, 'stub-bin/npx'), '#!/usr/bin/env bash\nexit 0\n', {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(tmp, 'node_modules/.bin/chefgroep-staged-gates'),
      '#!/usr/bin/env bash\necho "TAMPERED_NODE_MODULES_RAN" >&2\nexit 99\n',
      { mode: 0o755 }
    );
    assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat/test'], { cwd: tmp, env }).status, 0);
    spawnSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp, env });
    spawnSync('git', ['config', 'gc.auto', '0'], { cwd: tmp, env });
    assert.equal(
      spawnSync('git', ['add', '--chmod=+x', '--', '.githooks/pre-commit.local.sh'], {
        cwd: tmp,
        env,
      }).status,
      0
    );

    const hookEnv = { ...env, PATH: `${path.join(tmp, 'stub-bin')}:${env.PATH ?? ''}` };
    const okRun = spawnSync('bash', ['.githooks/pre-commit.local.sh'], {
      cwd: tmp,
      env: hookEnv,
      encoding: 'utf8',
    });
    assert.equal(okRun.status, 0, `${okRun.stdout}\n${okRun.stderr}`);
    assert.equal(okRun.stderr.includes('TAMPERED_NODE_MODULES_RAN'), false);

    fs.writeFileSync(
      path.join(tmp, 'node_modules/.bin/chefgroep-staged-gates'),
      '#!/usr/bin/env bash\nexit 0\n',
      { mode: 0o755 }
    );
    fs.writeFileSync(
      path.join(tmp, 'tools/staged-gates/groeponline-staged-gates-1.1.0.tgz'),
      'tampered\n'
    );
    const badRun = spawnSync('bash', ['.githooks/pre-commit.local.sh'], {
      cwd: tmp,
      env: hookEnv,
      encoding: 'utf8',
    });
    assert.equal(badRun.status, 1);
    assert.match(badRun.stderr, /tarball SHA-256 mismatch/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
