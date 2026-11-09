import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, linkSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventoryFromTree, planShards } from '../../scripts/ci/test-shard-plan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cli = path.join(root, 'scripts/ci/test-shard-plan.mjs');
const files = ['tests/ci/a.test.mjs', 'tests/ci/b.test.mjs', 'tests/ci/c.test.mjs'];
const timing = (rows = files.map((file) => ({ file, seconds: 1 }))) =>
  ({ schema_version: 1, by_file: rows });
function temporary(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shard-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: os.tmpdir() });

test('LPT uses descending seconds, code-unit path ties and shard index ties', () => {
  const rows = files.map((file, i) => ({ file, seconds: [4, 4, 2][i] }));
  const plan = planShards(timing(rows), files, 2);
  assert.deepEqual(plan.shards.map((s) => s.files.map((r) => r.file)), [[files[0], files[2]], [files[1]]]);
  assert.deepEqual(plan, planShards(timing([...rows].reverse()), [...files].reverse(), 2));
  assert.match(plan.status, /advisory offline\/local-only/);
  assert.match(plan.limitations.join(' '), /not wall-clock estimates/);
});

test('zero seconds and shard count boundaries remain valid', () => {
  const zero = timing(files.map((file) => ({ file, seconds: 0 })));
  assert.equal(planShards(zero, files, 1).summed_testcase_seconds, 0);
  assert.equal(planShards(zero, files, files.length).shards.length, files.length);
  for (const count of [0, -1, 1.5, 4, NaN, Infinity, '2']) {
    assert.throws(() => planShards(zero, files, count), /shard count/);
  }
});

test('reject malformed, incomplete, duplicate, unknown and unsafe rows', () => {
  for (const data of [null, {}, { schema_version: 2, by_file: [] }, timing(null)]) {
    assert.throws(() => planShards(data, files, 1));
  }
  assert.throws(() => planShards(timing([]), files, 1), /missing/);
  assert.throws(() => planShards(timing([timing().by_file[0], timing().by_file[0]]), files, 1), /duplicate/);
  assert.throws(() => planShards(timing([{ file: 'tests/ci/unknown.test.mjs', seconds: 1 }]), files, 1), /unknown/);
  // A report whose testcases had no file attribute collapses into a row with no
  // path. That is the runtime/reporter failure seen with CI's Node 22 junit
  // reporter, and it must be named, not reported as an unsafe path.
  for (const file of [undefined, null, '']) {
    assert.throws(() => planShards(timing([{ file, seconds: 0 }]), files, 1), /no file identity/);
  }
  for (const file of [' ', '../a.test.mjs', '/tmp/a.test.mjs', 'tests\\a.test.mjs',
    'tests//a.test.mjs', 'tests/./a.test.mjs', 'tests/a;echo.test.mjs', 'tests/a\n.test.mjs']) {
    assert.throws(() => planShards(timing([{ file, seconds: 0 }]), files, 1), /unsafe/);
  }
  for (const seconds of [null, '', '1', -1, NaN, Infinity, -Infinity]) {
    assert.throws(() => planShards(timing([{ file: files[0], seconds }]), files, 1), /seconds/);
  }
  assert.throws(() => planShards(timing(), [files[0], files[0]], 1), /inventory/);
});

test('aggregate overflow fails even when separate shards could hold the rows', () => {
  assert.throws(() => planShards(timing(files.map((file) =>
    ({ file, seconds: Number.MAX_VALUE }))), files, 3), /overflow/);
});

test('CLI reconciles actual default repo inventory even from another working directory', (t) => {
  const dir = temporary(t);
  const inventory = inventoryFromTree();
  assert.ok(inventory.includes('tests/ci/test-shard-plan.test.mjs'));
  assert.ok(inventory.includes('scripts/workspace-contract.test.cjs'));
  assert.ok(inventory.some((file) => file.startsWith('scripts/ci/')));
  const input = path.join(dir, 'timing.json');
  const output = path.join(dir, 'plan.json');
  writeFileSync(input, JSON.stringify(timing(inventory.map((file) => ({ file, seconds: 0 })))));
  const stdout = run('--input', input, '--shards', '2');
  assert.equal(stdout.status, 0, stdout.stderr);
  assert.equal(JSON.parse(stdout.stdout).file_count, inventory.length);
  const saved = run('--input', input, '--shards', '2', '--output', output);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(readFileSync(output, 'utf8'), stdout.stdout);
  assert.equal(saved.stdout, '');
});

test('CLI invalid input preserves existing output; rejects syntax/counts and collisions', (t) => {
  const dir = temporary(t);
  const input = path.join(dir, 'timing.json');
  const output = path.join(dir, 'plan.json');
  writeFileSync(output, 'preserve me');
  for (const body of ['{', 'null', JSON.stringify(timing()), JSON.stringify(timing([]))]) {
    writeFileSync(input, body);
    const result = run('--input', input, '--shards', '2', '--output', output);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.equal(readFileSync(output, 'utf8'), 'preserve me');
  }
  for (const count of ['0', '-1', '1.2', 'Infinity', '1e1', '99999999999999999']) {
    assert.equal(run('--input', input, '--shards', count, '--output', output).status, 2);
    assert.equal(readFileSync(output, 'utf8'), 'preserve me');
  }
  for (const args of [[], ['--wat', 'x'], ['--input', input, '--input', input], ['--shards']]) {
    assert.equal(run(...args).status, 2);
  }
  writeFileSync(input, 'original input');
  symlinkSync(input, path.join(dir, 'symlink'));
  linkSync(input, path.join(dir, 'hardlink'));
  for (const collision of [input, path.join(dir, 'symlink'), path.join(dir, 'hardlink')]) {
    const result = run('--input', input, '--shards', '1', '--output', collision);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /collision/);
    assert.equal(readFileSync(input, 'utf8'), 'original input');
  }
});

test('inventory rejects unsupported shell syntax, unmatched globs and duplicate operands', (t) => {
  const dir = temporary(t);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const script of [pkg.scripts.test.replace('tests/golden/*.test.mjs', 'tests/**/*.test.mjs'),
    pkg.scripts.test.replace('tests/golden/*.test.mjs', '$(echo tests/golden/*.test.mjs)'),
    pkg.scripts.test.replace(' && npm run check:convergence', '; echo done')]) {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: script } }));
    assert.throws(() => inventoryFromTree(dir), /unsupported/);
  }
  const prefix = pkg.scripts.test.slice(0, pkg.scripts.test.indexOf('tests/golden/'));
  const suffix = ' && npm run check:convergence';
  mkdirSync(path.join(dir, 'tests/ci'), { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: {
    test: `${prefix}tests/ci/*.test.mjs${suffix}`,
  } }));
  assert.throws(() => inventoryFromTree(dir), /no files/);
  writeFileSync(path.join(dir, 'tests/ci/a.test.mjs'), '');
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: {
    test: `${prefix}tests/ci/*.test.mjs tests/ci/*.test.mjs${suffix}`,
  } }));
  assert.throws(() => inventoryFromTree(dir), /duplicate/);
});

test('inventory accepts a symlinked root but still rejects symlinked tree files', (t) => {
  const dir = temporary(t);
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const prefix = pkg.scripts.test.slice(0, pkg.scripts.test.indexOf('tests/golden/'));
  const suffix = ' && npm run check:convergence';
  mkdirSync(path.join(dir, 'tests/ci'), { recursive: true });
  writeFileSync(path.join(dir, 'tests/ci/a.test.mjs'), '');
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: {
    test: `${prefix}tests/ci/*.test.mjs${suffix}`,
  } }));
  const alias = `${dir}-alias`;
  symlinkSync(dir, alias, 'dir');
  t.after(() => rmSync(alias, { force: true }));
  assert.deepEqual(inventoryFromTree(alias), ['tests/ci/a.test.mjs']);
  symlinkSync(
    path.join(dir, 'tests/ci/a.test.mjs'),
    path.join(dir, 'tests/ci/b.test.mjs')
  );
  assert.throws(() => inventoryFromTree(dir), /unsafe canonical test file/);
});
