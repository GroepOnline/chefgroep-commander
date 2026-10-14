import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// `npm run lint` is a hand-maintained `node --check` list. Without a guard it
// silently rots: 54 tracked first-party sources were unverified before this
// test existed. Every file below must appear in the lint command.
const TARGET_PATTERNS = [
  /^packages\/[^/]+\/src\/.*\.(?:js|mjs|cjs)$/,
  /^deploy\/.*\.mjs$/,
  /^scripts\/.*\.mjs$/,
  /^\.cursor\/skills\/.*\/helpers\/.*\.mjs$/,
];

function lintTargets() {
  return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .filter((file) => TARGET_PATTERNS.some((pattern) => pattern.test(file)))
    .sort();
}

function lintCheckedFiles() {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  return new Set([...scripts.lint.matchAll(/node --check ([^\s&]+)/g)].map((match) => match[1]));
}

test('lint enumerates every tracked first-party JavaScript source', () => {
  const checked = lintCheckedFiles();
  const missing = lintTargets().filter((file) => !checked.has(file));
  assert.deepEqual(missing, [], `npm run lint does not syntax-check: ${missing.join(', ')}`);
});

test('lint does not list files that are no longer tracked', () => {
  const targets = new Set(lintTargets());
  const stale = [...lintCheckedFiles()].filter((file) => !targets.has(file)).sort();
  assert.deepEqual(stale, [], `npm run lint lists untracked paths: ${stale.join(', ')}`);
});

test('lint excludes source-only TypeScript that node cannot execute', () => {
  const checked = lintCheckedFiles();
  const typescript = Object.keys(Object.fromEntries([...checked].map((f) => [f, 1]))).filter(
    (file) => file.endsWith('.ts')
  );
  assert.deepEqual(typescript, [], 'lint must not node --check TypeScript sources');
});
