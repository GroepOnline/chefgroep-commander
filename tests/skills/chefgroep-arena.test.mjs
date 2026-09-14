import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SKILL_DIR = path.join(ROOT, '.cursor/skills/chefgroep-arena');
const SKILL = path.join(SKILL_DIR, 'SKILL.md');
const PROMOTION = path.join(SKILL_DIR, 'PROMOTION.md');

function read(rel) {
  return fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8');
}

test('chefgroep-arena skill is a promotion-ready overlay of donor /arena', () => {
  const body = fs.readFileSync(SKILL, 'utf8');
  assert.match(body, /^---\n/);
  assert.match(body, /\nname: chefgroep-arena\n/);
  assert.match(body, /\/arena/);
  assert.match(body, /\/chefgroep-arena/);
  assert.match(body, /verschillende cases/);
  assert.match(body, /coverage arena/);
  assert.match(body, /## Modes/);
  assert.match(body, /same-brief/);
  assert.match(body, /## File-ownership walls/);
  assert.match(body, /## SHA-scoped judge/);
  assert.match(body, /node --test --test-reporter spec/);
  assert.match(body, /last `&&` command/);
  assert.match(body, /egress-scan\.json/);
  assert.match(body, /git add -u/);
  assert.match(body, /ManagePullRequest/);
  assert.match(body, /kater_pr_gate/);
  assert.match(body, /not `ce-babysit-pr`/);
  assert.match(body, /Do not copy Cursor Task slugs/);
  assert.match(body, /invoking runtime's currently exposed catalog/);
  assert.match(body, /active model policy/);
  assert.match(body, /report that lane unavailable/);
  assert.doesNotMatch(body, /claude-fable-5-1-thinking-max/);
  assert.doesNotMatch(body, /gpt-5\.6-sol-max/);
  assert.match(body, /cargo test --workspace --locked/);
  assert.match(body, /verify-chefgroep-commander/);
});

test('chefgroep-arena ships baker/judge/coordinator contracts and a copy path', () => {
  for (const rel of [
    'PROMOTION.md',
    'USAGE.md',
    'references/coverage-mode.md',
    'references/baker-contract.md',
    'references/judge-contract.md',
    'references/coordinator-checklist.md',
  ]) {
    assert.equal(fs.existsSync(path.join(SKILL_DIR, rel)), true, rel);
  }
  const promotion = fs.readFileSync(PROMOTION, 'utf8');
  assert.match(promotion, /skills\/chefgroep-arena/);
  assert.match(promotion, /CHEFGROEP_SKILLS_/);
  assert.match(promotion, /strip every `\(repo-local\)`/);
  assert.match(promotion, /What not to copy/);
  assert.match(promotion, /`verify-chefgroep-commander` stays a \*\*Commander-local\*\* skill/);
  assert.match(read('references/judge-contract.md'), /flip that invariant/);
  assert.match(read('references/baker-contract.md'), /Do not open pull requests/);
  assert.match(read('references/baker-contract.md'), /node --test --test-reporter spec/);
  assert.match(read('references/baker-contract.md'), /cargo test --workspace --locked/);
  assert.match(read('references/baker-contract.md'), /Never `--no-verify`/);
  assert.match(read('references/coordinator-checklist.md'), /git -C/);
  assert.match(read('references/judge-contract.md'), /SHIP or HOLD/);
  assert.match(read('references/coordinator-checklist.md'), /head branch/);
});
