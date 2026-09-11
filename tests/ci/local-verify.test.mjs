import assert from 'node:assert/strict';
import test from 'node:test';
import { validateTestPaths, runtimeCapabilities } from '../../scripts/local-verify.mjs';

test('local verification refuses a full-suite flag or out-of-repo test paths', () => {
  for (const paths of [
    [],
    ['--full'],
    ['../tests/gateway/app-surface.test.mjs'],
    ['tests/../outside.test.mjs'],
    ['tests/a.test.mjs', '--watch'],
  ]) {
    assert.throws(() => validateTestPaths(paths), /explicit/);
  }
  assert.deepEqual(validateTestPaths(['tests/gateway/app-surface.test.mjs']), [
    'tests/gateway/app-surface.test.mjs',
  ]);
});

test('local capability preflight reports actual SQLite and TypeScript support', async () => {
  const facts = await runtimeCapabilities();
  assert.equal(facts.node, process.version);
  assert.equal(facts.typescript, Boolean(process.features.typescript));
  assert.equal(typeof facts.sqlite_fts5, 'boolean');
});

test('a Node build without type stripping fails preflight before running tests', async () => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(
    process.execPath,
    ['--no-experimental-strip-types', 'scripts/local-verify.mjs', '--check'],
    { encoding: 'utf8' }
  );
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).typescript, false);
  assert.match(result.stderr, /lacks required/);
});
