import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// `npm test` enumerates test directories by hand. A directory added to disk but
// not to that command never runs in CI: tests/screen/capture.test.mjs (14
// tests) was silently excluded until this guard existed. Directories that are
// deliberately opt-in stay in ALLOWED_OPT_IN.
const ALLOWED_OPT_IN = new Map([
  [
    'browser',
    'requires an explicitly supplied installed Playwright module and browser (COMMANDER_TEST_PLAYWRIGHT_MODULE / COMMANDER_TEST_BROWSER); tests skip without them',
  ],
]);

function testScriptGlobDirs() {
  const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  return new Set(
    [...scripts.test.matchAll(/tests\/([A-Za-z0-9_-]+)\/\*\.test\.mjs/g)].map((match) => match[1])
  );
}

function trackedTestDirs() {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((file) => /^tests\/.+\/.*\.test\.mjs$/.test(file));
  return new Set(files.map((file) => file.split('/')[1]));
}

test('every tracked test directory runs in the canonical npm test command', () => {
  const globs = testScriptGlobDirs();
  const missing = [...trackedTestDirs()]
    .filter((dir) => !globs.has(dir))
    .filter((dir) => !ALLOWED_OPT_IN.has(dir))
    .sort();
  assert.deepEqual(
    missing,
    [],
    `npm test does not run these test directories: ${missing.join(', ')}`
  );
});

test('opt-in exclusions are real directories that still exist', () => {
  const dirs = trackedTestDirs();
  const stale = [...ALLOWED_OPT_IN.keys()].filter((dir) => !dirs.has(dir));
  assert.deepEqual(
    stale,
    [],
    `opt-in allowlist names directories with no tests: ${stale.join(', ')}`
  );
});

test('test globs do not reference directories that have no tests', () => {
  const globs = testScriptGlobDirs();
  const onDisk = new Set(
    readdirSync(path.join(root, 'tests'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  );
  const emptyGlobs = [...globs].filter((dir) => !onDisk.has(dir)).sort();
  assert.deepEqual(emptyGlobs, [], `npm test globs a missing directory: ${emptyGlobs.join(', ')}`);
});

test('a test directory on disk is never silently unrun', () => {
  const globs = testScriptGlobDirs();
  const onDisk = readdirSync(path.join(root, 'tests'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((dir) => existsSync(path.join(root, 'tests', dir)))
    .filter((dir) => existsSync(path.join(root, 'tests', dir)) && !ALLOWED_OPT_IN.has(dir));
  const unrun = onDisk.filter((dir) => !globs.has(dir)).sort();
  // A directory with no test files at all is inert, not a coverage hole.
  const withTests = unrun.filter((dir) =>
    readdirSync(path.join(root, 'tests', dir)).some((name) => name.endsWith('.test.mjs'))
  );
  assert.deepEqual(withTests, [], `test directories exist but never run: ${withTests.join(', ')}`);
});
