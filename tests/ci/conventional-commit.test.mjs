import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'scripts', 'check-conventional-commit.sh');

test('check-conventional-commit.sh --subject accepts expanded types, Linear 1GR-* scopes, and multi-scopes', () => {
  const valid = [
    'security(ci): mask auth header',
    'security: bound webhook reads',
    'a11y: fix focus order',
    'ci(1GR-2641): wire workflow',
    'chore(hooks,ci): add gate',
    'ci(1GR-2641,hooks): wire workflow and hooks',
    'fix(git/hooks)!: breaking change',
    'Merge pull request #1 from GroepOnline/main',
    'Revert "feat: old"',
  ];
  for (const subject of valid) {
    const res = spawnSync('bash', [SCRIPT, '--subject', subject], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `expected valid subject ${JSON.stringify(subject)}: ${res.stderr}`);
  }
});

test('check-conventional-commit.sh --subject rejects invalid scopes, non-conventional subjects, and commit-only prefixes', () => {
  const invalid = [
    'Convert workspace guard and git helpers to async APIs (#631)',
    'fixup! not a conventional title',
    'squash! feat: base',
    'amend! feat: base',
    'chore(hooks,): trailing comma',
    'chore(,ci): leading comma',
    'chore(hooks,,ci): empty segment',
    'chore(): empty scope',
    'chore(UPPER): invalid uppercase scope',
    'chore(1GR-): missing ticket digits',
    'chore(1GR-abc): non-digit ticket',
    '',
  ];
  for (const subject of invalid) {
    const res = spawnSync('bash', [SCRIPT, '--subject', subject], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    assert.equal(res.status, 1, `expected rejection for ${JSON.stringify(subject)}`);
    assert.match(res.stderr, /conventional commit required/);
  }
  const missing = spawnSync('bash', [SCRIPT, '--subject'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /usage:/);
});

test('check-conventional-commit.sh commit-msg file mode still allows fixup!, squash!, and amend! prefixes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-file-mode-'));
  try {
    const msgFile = path.join(dir, 'COMMIT_EDITMSG');
    for (const msg of ['fixup! feat: base\n', 'squash! feat: base\n', 'amend! feat: base\n']) {
      fs.writeFileSync(msgFile, msg, 'utf8');
      const res = spawnSync('bash', [SCRIPT, msgFile], { cwd: ROOT, encoding: 'utf8' });
      assert.equal(res.status, 0, `expected file mode to allow ${JSON.stringify(msg)}: ${res.stderr}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('conventional-commit.yml runs via pull_request on static OCI runner pool using base.sha checkout', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/conventional-commit.yml'), 'utf8');
  assert.match(wf, /^\s*pull_request:\s*$/m);
  assert.doesNotMatch(wf, /\bpull_request_target\b/);
  assert.doesNotMatch(wf, /dangerous-triggers/);
  assert.doesNotMatch(wf, /\bubuntu-latest\b/);
  assert.doesNotMatch(wf, /^\s*workflow_dispatch:/m);
  assert.doesNotMatch(wf, /vars\.COMMANDER_CI_RUNNER_GROUP/);
  assert.match(
    wf,
    /if:\s*github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository/
  );
  assert.match(wf, /^\s*group:\s*chefgroep-ci-ephemeral\s*$/m);
  assert.match(wf, /^\s*labels:\s*chefgroep-ci-oci\s*$/m);
  assert.match(wf, /ref:\s*\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}/);
  assert.match(wf, /persist-credentials:\s*false/);
  assert.match(wf, /PR_TITLE:\s*\$\{\{\s*github\.event\.pull_request\.title\s*\}\}/);
});

test('verify_gate.py self-test enforces conventional-commit.yml regardless of kit.json or hook_dir', () => {
  const py = `
import argparse, importlib.util, io, json, pathlib, shutil, subprocess, tempfile
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

repo_root = pathlib.Path.cwd()
spec = importlib.util.spec_from_file_location("vg_cc", repo_root / "scripts" / "verify_gate.py")
vg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vg)

files = (
    ".githooks/pre-commit", ".githooks/pre-push", ".githooks/commit-msg",
    ".githooks/kit.json", ".githooks/repo.json", ".verify-gate.json", ".gitattributes",
    "scripts/verify_gate.sh", "scripts/verify_gate.py", "scripts/install-hooks.sh",
    "scripts/scan-staged-secrets.sh", "scripts/scan_secrets.py",
    "scripts/check-conventional-commit.sh", "scripts/check_staged_token_limits.py",
    "scripts/check_ci_parity_hygiene.py", "scripts/check-linear-linkage-local.sh",
    "scripts/lint_workflow_policy.py",
    "scripts/ci-local.sh", ".github/workflows/ci.yml",
    ".github/workflows/verify-githooks-kit.yml", ".github/workflows/conventional-commit.yml",
)
with tempfile.TemporaryDirectory() as tmp:
    troot = pathlib.Path(tmp)
    subprocess.run(["git", "init", "-q"], cwd=troot, check=True)
    for rel in files:
        dst = troot / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(repo_root / rel, dst)
    subprocess.run(["git", "add", "-A"], cwd=troot, check=True)

    wf = troot / ".github" / "workflows" / "conventional-commit.yml"
    wf.unlink()
    err, out = io.StringIO(), io.StringIO()
    with mock.patch.object(vg, "ROOT", troot), redirect_stderr(err), redirect_stdout(out):
        rc = vg.cmd_self_test(argparse.Namespace())
    assert rc == 1, f"expected rc=1 when missing, got {rc}"
    assert "conventional-commit.yml" in err.getvalue(), err.getvalue()

    # Also enforced when .githooks/kit.json is absent.
    (troot / ".githooks" / "kit.json").unlink()
    err, out = io.StringIO(), io.StringIO()
    with mock.patch.object(vg, "ROOT", troot), redirect_stderr(err), redirect_stdout(out):
        rc = vg.cmd_self_test(argparse.Namespace())
    assert rc == 1, f"expected rc=1 without kit.json, got {rc}"
    assert "conventional-commit.yml" in err.getvalue(), err.getvalue()

    # Also enforced when hook_dir is not .githooks if scripts/check-conventional-commit.sh exists.
    manifest_path = troot / ".verify-gate.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["hook_dir"] = ".husky"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    (troot / ".husky").mkdir(exist_ok=True)
    shutil.copy2(troot / ".githooks" / "pre-commit", troot / ".husky" / "pre-commit")
    shutil.copy2(troot / ".githooks" / "pre-push", troot / ".husky" / "pre-push")
    err, out = io.StringIO(), io.StringIO()
    with mock.patch.object(vg, "ROOT", troot), redirect_stderr(err), redirect_stdout(out):
        rc = vg.cmd_self_test(argparse.Namespace())
    assert rc == 1, f"expected rc=1 with .husky + check-conventional-commit.sh, got {rc}"
    assert "conventional-commit.yml" in err.getvalue(), err.getvalue()

    wf.write_text("name: Conventional Commit\\njobs:\\n  noop:\\n    steps:\\n      - run: echo ok\\n", encoding="utf-8")
    err, out = io.StringIO(), io.StringIO()
    with mock.patch.object(vg, "ROOT", troot), redirect_stderr(err), redirect_stdout(out):
        rc = vg.cmd_self_test(argparse.Namespace())
    assert rc == 1, f"expected rc=1 when workflow omits validator invocation, got {rc}"
    assert "scripts/check-conventional-commit.sh" in err.getvalue(), err.getvalue()

    # Restore kit wiring and verify missing scripts/check-conventional-commit.sh is rejected.
    shutil.copy2(repo_root / ".githooks" / "kit.json", troot / ".githooks" / "kit.json")
    shutil.copy2(repo_root / ".github" / "workflows" / "conventional-commit.yml", wf)
    manifest["hook_dir"] = ".githooks"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    (troot / "scripts" / "check-conventional-commit.sh").unlink()
    err, out = io.StringIO(), io.StringIO()
    with mock.patch.object(vg, "ROOT", troot), redirect_stderr(err), redirect_stdout(out):
        rc = vg.cmd_self_test(argparse.Namespace())
    assert rc == 1, f"expected rc=1 when script missing, got {rc}"
    assert "missing required kit file: scripts/check-conventional-commit.sh" in err.getvalue(), err.getvalue()
`;
  const proc = spawnSync('python3', ['-'], { cwd: ROOT, input: py, encoding: 'utf8' });
  assert.equal(proc.status, 0, `${proc.stdout}\n${proc.stderr}`);
});
