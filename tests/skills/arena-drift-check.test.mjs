import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CHECK = path.join(REPO, 'scripts/check_arena_skill_drift.py');
const REQUIRED = [
  'SKILL.md',
  'PROMOTION.md',
  'USAGE.md',
  'references/baker-contract.md',
  'references/judge-contract.md',
  'references/coordinator-checklist.md',
  'references/coverage-mode.md',
];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-drift-'));
  const repo = path.join(root, 'repo');
  const worktrees = path.join(root, 'worktrees');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.copyFileSync(CHECK, path.join(repo, 'scripts/check_arena_skill_drift.py'));
  const canonical = path.join(repo, '.cursor/skills/chefgroep-arena');
  for (const rel of REQUIRED) {
    const target = path.join(canonical, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `canonical ${rel}\n`);
  }
  const snapshot = path.join(worktrees, 'pr999-fixture/.cursor/skills/chefgroep-arena');
  for (const rel of REQUIRED) {
    const target = path.join(snapshot, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `canonical ${rel}\n`);
  }
  return { root, repo, worktrees, snapshot };
}

function run(worktrees) {
  const check = path.join(path.dirname(worktrees), 'repo/scripts/check_arena_skill_drift.py');
  return spawnSync('python3', [check], {
    encoding: 'utf8',
    env: { ...process.env, ARENA_WORKTREES_ROOT: worktrees },
  });
}

test('arena drift check is green for identical snapshots', () => {
  const f = fixture();
  try {
    const result = run(f.worktrees);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /drift=0/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('arena drift check fails and names a divergent file', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.snapshot, 'SKILL.md'), 'changed\n');
    const result = run(f.worktrees);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /DRIFT/);
    assert.match(result.stdout, /SKILL\.md/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('arena drift check fails closed when the worktrees root is absent', () => {
  const f = fixture();
  try {
    fs.rmSync(f.worktrees, { recursive: true, force: true });
    const result = run(f.worktrees);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stdout, /worktrees root missing/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('arena drift check fails closed when no copy is present', () => {
  const f = fixture();
  try {
    fs.rmSync(f.snapshot, { recursive: true, force: true });
    const result = run(f.worktrees);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stdout, /no worktree copies/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

function runDefault(repo) {
  const env = { ...process.env };
  delete env.ARENA_WORKTREES_ROOT;
  return spawnSync('python3', [path.join(repo, 'scripts/check_arena_skill_drift.py')], {
    encoding: 'utf8',
    env,
  });
}

test('arena drift check defaults to sibling ../worktrees/chefgroep-commander without ARENA_WORKTREES_ROOT', () => {
  const f = fixture();
  try {
    const siblingWorktrees = path.join(f.root, 'worktrees/chefgroep-commander');
    const siblingSnapshot = path.join(
      siblingWorktrees,
      'pr999-default/.cursor/skills/chefgroep-arena'
    );
    for (const rel of REQUIRED) {
      const target = path.join(siblingSnapshot, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `canonical ${rel}\n`);
    }
    const result = runDefault(f.repo);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /drift=0/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test('arena drift check fails closed with sibling path when default worktrees root is absent', () => {
  const f = fixture();
  try {
    const result = runDefault(f.repo);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stdout, /worktrees root missing:.*worktrees\/chefgroep-commander/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
