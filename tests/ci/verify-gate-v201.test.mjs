import test from 'node:test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runPy(code) {
  execFileSync('python3', ['-B', '-c', code], { cwd: ROOT, stdio: 'pipe' });
}

test('verify_gate.py v2.0.1 fails closed on missing .githooks/kit.json and commented-out hook checks', () => {
  runPy(`
import hashlib, json, os, pathlib, shutil, subprocess, tempfile

repo_root = pathlib.Path.cwd()
script = repo_root / "scripts" / "verify_gate.py"

def sha256_lf(p: pathlib.Path) -> str:
    return hashlib.sha256(p.read_bytes().replace(b"\\r\\n", b"\\n")).hexdigest()

def make_repo(base: pathlib.Path, name: str, staged_checks: str = "standard") -> pathlib.Path:
    repo = base / name
    repo.mkdir(parents=True)
    for d in (".githooks", "scripts", ".github/workflows"):
        (repo / d).mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "gate@example.invalid"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Gate Test"], cwd=repo, check=True)
    subprocess.run(["git", "config", "maintenance.auto", "false"], cwd=repo, check=True)
    subprocess.run(["git", "config", "gc.auto", "0"], cwd=repo, check=True)
    shutil.copy2(script, repo / "scripts" / "verify_gate.py")
    (repo / "scripts" / "verify_gate.py").chmod(0o755)
    pre_commit = (
        "#!/usr/bin/env bash\\nset -euo pipefail\\nchefgroep-staged-gates staged\\n"
        "python3 scripts/verify_gate.py run --no-record\\nexec python3 scripts/verify_gate.py record\\n"
        if staged_checks == "chefgroep-staged-gates"
        else "#!/usr/bin/env bash\\nset -euo pipefail\\nbash scripts/scan-staged-secrets.sh\\n"
        "git diff --cached --check\\npython3 scripts/check_staged_token_limits.py\\n"
        "python3 scripts/check_ci_parity_hygiene.py --staged\\n"
        "python3 scripts/verify_gate.py run --no-record\\nexec python3 scripts/verify_gate.py record\\n"
    )
    files = (
        (".githooks/pre-commit", pre_commit, 0o755),
        (".githooks/pre-push", '#!/usr/bin/env bash\\nexec python3 scripts/verify_gate.py check --remote-url "$2"\\n', 0o755),
        (".githooks/commit-msg", '#!/usr/bin/env bash\\nexec bash scripts/check-conventional-commit.sh "$1"\\n', 0o755),
        (".githooks/repo.json", json.dumps({"gate_command": "bash scripts/ci-local.sh"}) + "\\n", 0o644),
        ("scripts/verify_gate.sh", "#!/usr/bin/env bash\\nexec python3 scripts/verify_gate.py run\\n", 0o755),
        ("scripts/install-hooks.sh", "#!/usr/bin/env bash\\ngit config core.hooksPath .githooks\\nchmod +x .githooks/pre-push\\n", 0o755),
        ("scripts/check-conventional-commit.sh", "#!/usr/bin/env bash\\nexit 0\\n", 0o755),
        ("scripts/scan-staged-secrets.sh", "#!/usr/bin/env bash\\nexit 0\\n", 0o755),
        ("scripts/check_staged_token_limits.py", "raise SystemExit(0)\\n", 0o644),
        ("scripts/check_ci_parity_hygiene.py", "raise SystemExit(0)\\n", 0o755),
        ("scripts/scan_secrets.py", "raise SystemExit(0)\\n", 0o644),
        ("scripts/ci-local.sh", "#!/usr/bin/env bash\\npython3 scripts/verify_gate.py self-test\\npython3 scripts/check_ci_parity_hygiene.py --tracked\\n", 0o755),
        (".github/workflows/ci.yml", "name: CI\\njobs:\\n  g:\\n    steps:\\n      - run: python3 scripts/verify_gate.py self-test\\n      - run: python3 scripts/check_ci_parity_hygiene.py --tracked\\n", 0o644),
        (".github/workflows/conventional-commit.yml",
         "name: CC\\njobs:\\n  cc:\\n    steps:\\n      - env:\\n          PR_TITLE: \${{ github.event.pull_request.title }}\\n"
         '        run: bash scripts/check-conventional-commit.sh --subject "$PR_TITLE"\\n', 0o644),
        (".gitattributes", "*.sh text eol=lf\\n.githooks/* text eol=lf\\n", 0o644),
    )
    for rel, body, mode in files:
        p = repo / rel
        p.write_text(body, encoding="utf-8")
        p.chmod(mode)
    managed_paths = (
        ".githooks/commit-msg", ".githooks/pre-commit", ".githooks/pre-push",
        "scripts/check-conventional-commit.sh", "scripts/install-hooks.sh",
        "scripts/scan-staged-secrets.sh", "scripts/scan_secrets.py",
        "scripts/verify_gate.py", "scripts/verify_gate.sh",
    )
    managed = {rel: sha256_lf(repo / rel) for rel in managed_paths}
    (repo / ".githooks" / "kit.json").write_text(
        json.dumps({"kit": "groeponline/githooks-kit", "version": "1.1.0", "managed_files": managed}) + "\\n",
        encoding="utf-8",
    )
    (repo / ".verify-gate.json").write_text(json.dumps({
        "version": 1, "verifier_version": "2.0.1", "verifier_sha256": sha256_lf(repo / "scripts/verify_gate.py"),
        "canonical_gate": "bash scripts/ci-local.sh", "hook_dir": ".githooks", "stamp_mode": "pre-commit",
        "wrapper": "scripts/verify_gate.sh", "installer": "scripts/install-hooks.sh",
        "ci_scripts": ["scripts/ci-local.sh"], "ci_workflows": [".github/workflows/ci.yml"],
        "pre_commit_gate_needle": "verify_gate.py run --no-record", "wrapper_gate_needle": "verify_gate.py run",
        "staged_checks": staged_checks,
    }) + "\\n", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=repo, check=True)
    return repo

with tempfile.TemporaryDirectory() as tmp:
    # 1. Missing .githooks/kit.json must fail closed
    repo = make_repo(pathlib.Path(tmp), "repo1", "standard")
    ok = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo, capture_output=True, text=True)
    assert ok.returncode == 0, ok.stdout + ok.stderr
    (repo / ".githooks" / "kit.json").unlink()
    bad = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo, capture_output=True, text=True)
    assert bad.returncode == 1 and "missing required kit manifest: .githooks/kit.json" in bad.stderr, bad.stderr

    # 2. Commenting out standard staged checks must fail
    repo2 = make_repo(pathlib.Path(tmp), "repo2", "standard")
    orig = (repo2 / ".githooks" / "pre-commit").read_text(encoding="utf-8")
    for needle in ("scan-staged-secrets.sh", "git diff --cached --check", "check_staged_token_limits.py", "check_ci_parity_hygiene.py --staged"):
        mut = "\\n".join(f"# {ln}" if needle in ln else ln for ln in orig.splitlines()) + "\\n"
        (repo2 / ".githooks" / "pre-commit").write_text(mut, encoding="utf-8")
        kit = json.loads((repo2 / ".githooks" / "kit.json").read_text(encoding="utf-8"))
        kit["managed_files"][".githooks/pre-commit"] = sha256_lf(repo2 / ".githooks" / "pre-commit")
        (repo2 / ".githooks" / "kit.json").write_text(json.dumps(kit) + "\\n", encoding="utf-8")
        res = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo2, capture_output=True, text=True)
        assert res.returncode == 1 and needle in res.stderr, (needle, res.stderr)

    # 2b. Echoed, non-executing, conditional, loop-scoped, or uncalled-function staged hygiene mentions must fail while real invocations pass
    for bogus in (
        'echo "check_ci_parity_hygiene.py --staged"',
        "python3 scripts/check_ci_parity_hygiene.py --staged || true",
        "if false; then\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\nfi",
        "if false; then python3 scripts/check_ci_parity_hygiene.py --staged; fi",
        "if true; then\\n  echo ok\\nelif false; then\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\nelse\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\nfi",
        'case "\${SKIP:-}" in\\n  "")\\n    python3 scripts/check_ci_parity_hygiene.py --staged\\n    ;;\\nesac',
        "while false; do\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\ndone",
        "while false; do python3 scripts/check_ci_parity_hygiene.py --staged; done",
        "until true; do\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\ndone",
        "for _ in ; do\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\ndone",
        "run_hygiene() { python3 scripts/check_ci_parity_hygiene.py --staged; }",
        "run_hygiene() {\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\n}",
        "function run_hygiene {\\n  {\\n    echo nested\\n  }\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\n}",
        "run_hygiene() (\\n  python3 scripts/check_ci_parity_hygiene.py --staged\\n)",
    ):
        (repo2 / ".githooks" / "pre-commit").write_text(
            orig.replace("python3 scripts/check_ci_parity_hygiene.py --staged", bogus),
            encoding="utf-8",
        )
        kit = json.loads((repo2 / ".githooks" / "kit.json").read_text(encoding="utf-8"))
        kit["managed_files"][".githooks/pre-commit"] = sha256_lf(repo2 / ".githooks" / "pre-commit")
        (repo2 / ".githooks" / "kit.json").write_text(json.dumps(kit) + "\\n", encoding="utf-8")
        res = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo2, capture_output=True, text=True)
        assert res.returncode == 1 and "check_ci_parity_hygiene.py --staged" in res.stderr, (bogus, res.stderr)

    # Unconditional staged hygiene invocation after closed if/case/loop/function blocks must still pass
    after_cond = (
        'if false; then\\n  echo skip\\nfi\\n'
        'case "\${MODE:-}" in\\n  x) echo x ;;\\nesac\\n'
        'while false; do\\n  echo loop\\ndone\\n'
        'for x in a; do echo "\$x"; done\\n'
        'helper_fn() {\\n  echo helper\\n}\\n'
        "python3 scripts/check_ci_parity_hygiene.py --staged"
    )
    (repo2 / ".githooks" / "pre-commit").write_text(
        orig.replace("python3 scripts/check_ci_parity_hygiene.py --staged", after_cond),
        encoding="utf-8",
    )
    kit = json.loads((repo2 / ".githooks" / "kit.json").read_text(encoding="utf-8"))
    kit["managed_files"][".githooks/pre-commit"] = sha256_lf(repo2 / ".githooks" / "pre-commit")
    (repo2 / ".githooks" / "kit.json").write_text(json.dumps(kit) + "\\n", encoding="utf-8")
    res_ok = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo2, capture_output=True, text=True)
    assert res_ok.returncode == 0, res_ok.stdout + res_ok.stderr

    # 2b-ii. Helper enabling errexit must be carried when called at top level, and rejected when uncalled/conditional/subshell/disabled
    no_errexit = orig.replace("set -euo pipefail\\n", "")
    for helper_ok in (
        "enable_strict() {\\n  set -euo pipefail\\n}\\nenable_strict\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        "enable_strict() { set -e; }\\nenable_strict\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        "function enable_strict {\\n  set -o errexit\\n}\\nenable_strict\\npython3 scripts/check_ci_parity_hygiene.py --staged",
    ):
        (repo2 / ".githooks" / "pre-commit").write_text(
            no_errexit.replace("python3 scripts/check_ci_parity_hygiene.py --staged", helper_ok),
            encoding="utf-8",
        )
        kit = json.loads((repo2 / ".githooks" / "kit.json").read_text(encoding="utf-8"))
        kit["managed_files"][".githooks/pre-commit"] = sha256_lf(repo2 / ".githooks" / "pre-commit")
        (repo2 / ".githooks" / "kit.json").write_text(json.dumps(kit) + "\\n", encoding="utf-8")
        res_h_ok = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo2, capture_output=True, text=True)
        assert res_h_ok.returncode == 0, (helper_ok, res_h_ok.stdout + res_h_ok.stderr)

    for helper_bad in (
        "enable_strict() {\\n  set -e\\n}\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        "enable_strict() (\\n  set -e\\n)\\nenable_strict\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        "enable_strict() {\\n  if false; then\\n    set -e\\n  fi\\n}\\nenable_strict\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        "enable_strict() {\\n  set -e\\n  set +e\\n}\\nenable_strict\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        "enable_strict() { set -e; }\\nfalse && enable_strict\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        "enable_strict() { set -e; }\\nenable_strict | cat\\npython3 scripts/check_ci_parity_hygiene.py --staged",
    ):
        (repo2 / ".githooks" / "pre-commit").write_text(
            no_errexit.replace("python3 scripts/check_ci_parity_hygiene.py --staged", helper_bad),
            encoding="utf-8",
        )
        kit = json.loads((repo2 / ".githooks" / "kit.json").read_text(encoding="utf-8"))
        kit["managed_files"][".githooks/pre-commit"] = sha256_lf(repo2 / ".githooks" / "pre-commit")
        (repo2 / ".githooks" / "kit.json").write_text(json.dumps(kit) + "\\n", encoding="utf-8")
        res_h_bad = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo2, capture_output=True, text=True)
        assert res_h_bad.returncode == 1 and "check_ci_parity_hygiene.py --staged" in res_h_bad.stderr, (helper_bad, res_h_bad.stderr)

    # Helper disabling errexit after top-level set -e must cause rejection
    (repo2 / ".githooks" / "pre-commit").write_text(
        orig.replace(
            "python3 scripts/check_ci_parity_hygiene.py --staged",
            "relax() {\\n  set +e\\n}\\nrelax\\npython3 scripts/check_ci_parity_hygiene.py --staged",
        ),
        encoding="utf-8",
    )
    kit = json.loads((repo2 / ".githooks" / "kit.json").read_text(encoding="utf-8"))
    kit["managed_files"][".githooks/pre-commit"] = sha256_lf(repo2 / ".githooks" / "pre-commit")
    (repo2 / ".githooks" / "kit.json").write_text(json.dumps(kit) + "\\n", encoding="utf-8")
    res_relax = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo2, capture_output=True, text=True)
    assert res_relax.returncode == 1 and "check_ci_parity_hygiene.py --staged" in res_relax.stderr, res_relax.stderr

    # 2c. check_ci_parity_hygiene.py --tracked still reads working-tree files when GIT_INDEX_FILE is set
    import os
    hyg_repo = pathlib.Path(tmp) / "hyg_repo"
    hyg_repo.mkdir()
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=hyg_repo, check=True)
    subprocess.run(["git", "config", "user.email", "t@e.com"], cwd=hyg_repo, check=True)
    subprocess.run(["git", "config", "user.name", "T"], cwd=hyg_repo, check=True)
    (hyg_repo / "scripts").mkdir()
    demo_sh = hyg_repo / "scripts" / "demo.sh"
    demo_sh.write_text("#!/usr/bin/env bash\\ntrap 'echo ok' EXIT\\n", encoding="utf-8")
    subprocess.run(["git", "add", "scripts/demo.sh"], cwd=hyg_repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=hyg_repo, check=True)
    temp_idx = pathlib.Path(tmp) / "hyg.index"
    hyg_env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    hyg_env["GIT_INDEX_FILE"] = str(temp_idx)
    subprocess.run(["git", "read-tree", "HEAD"], cwd=hyg_repo, env=hyg_env, check=True)
    demo_sh.write_text('#!/usr/bin/env bash\\ntrap "echo bad" EXIT\\n', encoding="utf-8")
    res_hyg = subprocess.run(
        ["python3", str(pathlib.Path("scripts/check_ci_parity_hygiene.py").resolve()), "--tracked", "--repo-root", str(hyg_repo)],
        env=hyg_env,
        capture_output=True,
        text=True,
    )
    assert res_hyg.returncode == 1 and "shell-double-quoted-trap" in res_hyg.stderr, res_hyg.stderr

    # 3. Commenting out chefgroep-staged-gates must fail
    repo3 = make_repo(pathlib.Path(tmp), "repo3", "chefgroep-staged-gates")
    ok3 = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo3, capture_output=True, text=True)
    assert ok3.returncode == 0, ok3.stdout + ok3.stderr
    pc3 = repo3 / ".githooks" / "pre-commit"
    pc3.write_text(pc3.read_text(encoding="utf-8").replace("chefgroep-staged-gates staged", "# chefgroep-staged-gates staged"), encoding="utf-8")
    kit3 = json.loads((repo3 / ".githooks" / "kit.json").read_text(encoding="utf-8"))
    kit3["managed_files"][".githooks/pre-commit"] = sha256_lf(pc3)
    (repo3 / ".githooks" / "kit.json").write_text(json.dumps(kit3) + "\\n", encoding="utf-8")
    bad3 = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo3, capture_output=True, text=True)
    assert bad3.returncode == 1 and "chefgroep-staged-gates" in bad3.stderr, bad3.stderr

    # 4. Non-executing chefgroep-staged-gates mentions must fail while real invocations pass
    orig3 = (
        "#!/usr/bin/env bash\\nset -euo pipefail\\nchefgroep-staged-gates staged\\n"
        "python3 scripts/verify_gate.py run --no-record\\nexec python3 scripts/verify_gate.py record\\n"
    )
    for bogus in (
        "echo chefgroep-staged-gates",
        "echo chefgroep-staged-gates staged",
        'TOOL="chefgroep-staged-gates staged"',
        "chefgroep-staged-gates staged || true",
        "true || chefgroep-staged-gates staged",
        "if chefgroep-staged-gates staged || true; then",
        "if chefgroep-staged-gates staged; then",
    ):
        pc3.write_text(orig3.replace("chefgroep-staged-gates staged", bogus), encoding="utf-8")
        kit3["managed_files"][".githooks/pre-commit"] = sha256_lf(pc3)
        (repo3 / ".githooks" / "kit.json").write_text(json.dumps(kit3) + "\\n", encoding="utf-8")
        res = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo3, capture_output=True, text=True)
        assert res.returncode == 1 and "chefgroep-staged-gates" in res.stderr, (bogus, res.stderr)
    for valid in (
        "exec chefgroep-staged-gates staged",
        "pnpm exec chefgroep-staged-gates staged",
        "npx --no-install chefgroep-staged-gates staged",
        "chefgroep-staged-gates staged || exit 1",
    ):
        pc3.write_text(orig3.replace("chefgroep-staged-gates staged", valid), encoding="utf-8")
        kit3["managed_files"][".githooks/pre-commit"] = sha256_lf(pc3)
        (repo3 / ".githooks" / "kit.json").write_text(json.dumps(kit3) + "\\n", encoding="utf-8")
        res = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo3, capture_output=True, text=True)
        assert res.returncode == 0, (valid, res.stdout + res.stderr)

    # 5. Commented-out verify-githooks-kit.yml reusable workflow must fail self-test
    repo5 = make_repo(pathlib.Path(tmp), "repo5", "standard")
    (repo5 / ".github" / "workflows" / "verify-githooks-kit.yml").write_text(
        "name: Kit\\njobs:\\n  k:\\n    steps:\\n      - run: python3 scripts/verify_gate.py self-test\\n",
        encoding="utf-8",
    )
    ci5 = repo5 / ".github" / "workflows" / "ci.yml"
    ci5.write_text("name: CI\\njobs:\\n  kit:\\n    uses: ./.github/workflows/verify-githooks-kit.yml\\n  hygiene:\\n    steps:\\n      - run: python3 scripts/check_ci_parity_hygiene.py --tracked\\n", encoding="utf-8")
    ok5 = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo5, capture_output=True, text=True)
    assert ok5.returncode == 0, ok5.stdout + ok5.stderr
    ci5.write_text("name: CI\\njobs:\\n  kit:\\n    # uses: ./.github/workflows/verify-githooks-kit.yml\\n    steps:\\n      - run: echo ok\\n", encoding="utf-8")
    bad5 = subprocess.run(["python3", "scripts/verify_gate.py", "self-test"], cwd=repo5, capture_output=True, text=True)
    assert bad5.returncode == 1 and ".github/workflows/ci.yml" in bad5.stderr, bad5.stderr

    # 6. cmd_run and cmd_record align on manifest canonical_gate even when repo.json differs or --manifest is passed
    repo6 = make_repo(pathlib.Path(tmp), "repo6", "standard")
    (repo6 / "scripts" / "ci.sh").write_text("#!/usr/bin/env bash\\nexit 0\\n", encoding="utf-8")
    (repo6 / "scripts" / "ci.sh").chmod(0o755)
    (repo6 / "scripts" / "ci-local.sh").write_text("#!/usr/bin/env bash\\nexit 0\\n", encoding="utf-8")
    (repo6 / "scripts" / "ci-local.sh").chmod(0o755)
    (repo6 / ".githooks" / "repo.json").write_text(json.dumps({"gate_command": "bash scripts/ci.sh"}) + "\\n", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=repo6, check=True)
    run6 = subprocess.run(["python3", "scripts/verify_gate.py", "run"], cwd=repo6, capture_output=True, text=True)
    assert run6.returncode == 0 and "bash scripts/ci-local.sh" in run6.stdout, run6.stdout + run6.stderr
    alt = json.loads((repo6 / ".verify-gate.json").read_text(encoding="utf-8"))
    alt["canonical_gate"] = "bash scripts/ci.sh"
    alt_path = repo6 / ".verify-gate-alt.json"
    alt_path.write_text(json.dumps(alt) + "\\n", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=repo6, check=True)
    run6_alt = subprocess.run(["python3", "scripts/verify_gate.py", "--manifest", str(alt_path), "run"], cwd=repo6, capture_output=True, text=True)
    assert run6_alt.returncode == 0 and "bash scripts/ci.sh" in run6_alt.stdout, run6_alt.stdout + run6_alt.stderr
`);
});

test('verify_gate.py v2.0.1 parallel record processes preserve all stamps with no leftover tmp files', () => {
  runPy(`
import json, pathlib, shutil, subprocess, tempfile

repo_root = pathlib.Path.cwd()
with tempfile.TemporaryDirectory() as tmp:
    repo = pathlib.Path(tmp) / "repo"
    (repo / "scripts").mkdir(parents=True)
    shutil.copy2(repo_root / "scripts" / "verify_gate.py", repo / "scripts" / "verify_gate.py")
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.email", "gate@example.invalid"], cwd=repo, check=True)
    subprocess.run(["git", "config", "user.name", "Gate Test"], cwd=repo, check=True)
    subprocess.run(["git", "config", "maintenance.auto", "false"], cwd=repo, check=True)
    subprocess.run(["git", "config", "gc.auto", "0"], cwd=repo, check=True)
    (repo / "README.md").write_text("base\\n", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "base"], cwd=repo, check=True)

    worker = (
        "import argparse, importlib.util, sys\\n"
        "spec = importlib.util.spec_from_file_location('vg', 'scripts/verify_gate.py')\\n"
        "mod = importlib.util.module_from_spec(spec)\\n"
        "spec.loader.exec_module(mod)\\n"
        "tree = sys.argv[1]\\n"
        "mod.staged_tree = lambda cwd=None: tree\\n"
        "raise SystemExit(mod.cmd_record(argparse.Namespace(manifest=None, gate='bash scripts/ci.sh')))\\n"
    )
    trees = [f"{i:040x}" for i in range(1, 9)]
    procs = [
        subprocess.Popen(["python3", "-c", worker, t], cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        for t in trees
    ]
    try:
        for p in procs:
            out, err = p.communicate(timeout=15)
            assert p.returncode == 0, out + err
    except BaseException:
        for p in procs:
            if p.poll() is None:
                p.kill()
        for p in procs:
            p.communicate()
        raise

    git_dir = pathlib.Path(subprocess.check_output(["git", "rev-parse", "--absolute-git-dir"], cwd=repo, text=True).strip())
    ledger = json.loads((git_dir / "chef-verify-gate.json").read_text(encoding="utf-8"))
    recorded = {e["tree"] for e in ledger["entries"]}
    for t in trees:
        assert t in recorded, (t, recorded)
    assert list(git_dir.glob("*.tmp")) == []
`);
});

test('verify_gate.py _check_hook_and_wrapper_wiring records missing or unreadable installer without traceback', () => {
  runPy(`
import importlib.util, pathlib, tempfile
from unittest import mock

repo_root = pathlib.Path.cwd()
spec = importlib.util.spec_from_file_location("vg_wiring", repo_root / "scripts" / "verify_gate.py")
vg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vg)

manifest = {
    "stamp_mode": "pre-commit",
    "pre_commit_gate_needle": "verify_gate.py run --no-record",
    "wrapper": "scripts/verify_gate.sh",
    "wrapper_gate_needle": "verify_gate.py run",
    "installer": "scripts/install-hooks.sh",
}
texts = {
    "pre_commit": "python3 scripts/verify_gate.py run --no-record\\npython3 scripts/verify_gate.py record\\n",
    "pre_push": 'python3 scripts/verify_gate.py check --remote-url "$2"\\n',
    "wrapper": "python3 scripts/verify_gate.py run\\n",
}
with tempfile.TemporaryDirectory() as tmp:
    troot = pathlib.Path(tmp)
    (troot / "scripts").mkdir(parents=True)
    failures = []
    with mock.patch.object(vg, "ROOT", troot):
        vg._check_hook_and_wrapper_wiring(manifest, troot / ".githooks", texts, failures)
    assert any("missing required file: scripts/install-hooks.sh" in f for f in failures), failures

    (troot / "scripts" / "install-hooks.sh").mkdir()
    failures_os = []
    with mock.patch.object(vg, "ROOT", troot):
        vg._check_hook_and_wrapper_wiring(manifest, troot / ".githooks", texts, failures_os)
    assert any("unable to read scripts/install-hooks.sh" in f for f in failures_os), failures_os
`);
});
