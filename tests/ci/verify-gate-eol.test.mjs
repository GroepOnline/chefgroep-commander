import test from 'node:test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function runPy(code) {
  execFileSync('python3', ['-B', '-c', code], { cwd: ROOT, stdio: 'pipe' });
}

test('verify_gate._gitattributes_missing_lf_rules evaluates effective git attributes across overrides and nested files', () => {
  runPy(`
import importlib.util
import subprocess
import tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location("verify_gate", Path("scripts/verify_gate.py"))
vg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vg)

def make_repo(tmp_dir: Path, root_ga: str | None, nested_ga: tuple[str, str] | None = None) -> Path:
    repo = tmp_dir / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    subprocess.run(["git", "config", "maintenance.auto", "false"], cwd=repo, check=True)
    subprocess.run(["git", "config", "gc.auto", "0"], cwd=repo, check=True)
    (repo / ".githooks").mkdir()
    (repo / "scripts").mkdir()
    (repo / ".githooks" / "pre-commit").write_text("#!/usr/bin/env bash\\nexit 0\\n", encoding="utf-8")
    (repo / "scripts" / "ci.sh").write_text("#!/usr/bin/env bash\\nexit 0\\n", encoding="utf-8")
    if root_ga is not None:
        (repo / ".gitattributes").write_text(root_ga, encoding="utf-8")
    if nested_ga is not None:
        nested_path = repo / nested_ga[0]
        nested_path.parent.mkdir(parents=True, exist_ok=True)
        nested_path.write_text(nested_ga[1], encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    return repo

# 1. Missing .gitattributes returns None
with tempfile.TemporaryDirectory() as tmp:
    repo = make_repo(Path(tmp), None)
    assert vg._gitattributes_missing_lf_rules(repo) is None

# 2. Standard explicit rules pass
with tempfile.TemporaryDirectory() as tmp:
    repo = make_repo(Path(tmp), "*.sh text eol=lf\\n.githooks/* text eol=lf\\n")
    assert vg._gitattributes_missing_lf_rules(repo) == []

# 3. Blanket * eol=lf rule passes
with tempfile.TemporaryDirectory() as tmp:
    repo = make_repo(Path(tmp), "* eol=lf\\n")
    assert vg._gitattributes_missing_lf_rules(repo) == []

# 4. Later more-specific CRLF rule fails and names the affected script
with tempfile.TemporaryDirectory() as tmp:
    repo = make_repo(Path(tmp), "*.sh text eol=lf\\n.githooks/* text eol=lf\\nscripts/*.sh eol=crlf\\n")
    missing = vg._gitattributes_missing_lf_rules(repo)
    assert missing == ["scripts/ci.sh"], missing

# 5. Later wildcard CRLF rule fails
with tempfile.TemporaryDirectory() as tmp:
    repo = make_repo(Path(tmp), "*.sh text eol=lf\\n.githooks/* text eol=lf\\n* eol=crlf\\n")
    missing = vg._gitattributes_missing_lf_rules(repo)
    assert missing and "*.sh" in missing and "scripts/ci.sh" in missing, missing

# 6. Later binary or -text rule disables LF normalization and fails
for override in ("scripts/*.sh binary\\n", "scripts/*.sh -text\\n", "scripts/*.sh -eol\\n"):
    with tempfile.TemporaryDirectory() as tmp:
        repo = make_repo(Path(tmp), f"*.sh text eol=lf\\n.githooks/* text eol=lf\\n{override}")
        missing = vg._gitattributes_missing_lf_rules(repo)
        assert missing == ["scripts/ci.sh"], (override, missing)

# 7. Nested .gitattributes CRLF override fails
with tempfile.TemporaryDirectory() as tmp:
    repo = make_repo(
        Path(tmp),
        "*.sh text eol=lf\\n.githooks/* text eol=lf\\n",
        ("scripts/.gitattributes", "*.sh eol=crlf\\n"),
    )
    missing = vg._gitattributes_missing_lf_rules(repo)
    assert missing and "scripts/ci.sh" in missing, missing
`);
});

test('verify_gate.verifier_sha256 normalizes CRLF line endings to match LF hash', () => {
  runPy(`
import importlib.util
import tempfile
from pathlib import Path

src = Path("scripts/verify_gate.py")
spec_lf = importlib.util.spec_from_file_location("verify_gate_lf", src)
vg_lf = importlib.util.module_from_spec(spec_lf)
spec_lf.loader.exec_module(vg_lf)

with tempfile.TemporaryDirectory() as tmp:
    crlf_copy = Path(tmp) / "verify_gate.py"
    crlf_copy.write_bytes(src.read_bytes().replace(b"\\r\\n", b"\\n").replace(b"\\n", b"\\r\\n"))
    spec_crlf = importlib.util.spec_from_file_location("verify_gate_crlf", crlf_copy)
    vg_crlf = importlib.util.module_from_spec(spec_crlf)
    spec_crlf.loader.exec_module(vg_crlf)
    assert vg_crlf.verifier_sha256() == vg_lf.verifier_sha256()
`);
});
