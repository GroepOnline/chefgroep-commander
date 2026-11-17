import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RELEASE_METADATA_PATHS,
  evaluate,
  isReleaseMetadataPath,
  productChangesSinceTag,
} from '../../scripts/ci/release-tag-ownership.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'scripts/ci/release-tag-ownership.mjs');

function env() {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: 'release',
    GIT_AUTHOR_EMAIL: 'release@test',
    GIT_COMMITTER_NAME: 'release',
    GIT_COMMITTER_EMAIL: 'release@test',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
}

function git(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: env() });
  assert.equal(result.status, 0, `git ${args.join(' ')}\n${result.stderr}${result.stdout}`);
  return result.stdout.trim();
}

function write(dir, relative, content) {
  const file = path.join(dir, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function fixture(t, version = '0.3.7') {
  const dir = mkdtempSync(path.join(tmpdir(), 'commander-tag-owner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, 'package.json', JSON.stringify({ name: 'fixture', version }, null, 2) + '\n');
  write(dir, 'packages/execution/src/index.js', 'export const a = 1;\n');
  write(dir, 'docs/RELEASE.md', '# release\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  return dir;
}

test('an untagged version is available for a separately authorized cut', (t) => {
  const dir = fixture(t);
  const result = evaluate({ root: dir });
  assert.equal(result.status, 0);
  assert.match(result.message, /v0\.3\.7 is available/);
});

test('an existing tag with only metadata changes may be repaired on main', (t) => {
  const dir = fixture(t);
  git(dir, ['tag', 'v0.3.7']);
  write(dir, 'docs/RELEASE.md', '# release update\n');
  write(dir, 'tests/ci/example.test.mjs', 'export const b = 2;\n');
  write(dir, '.github/workflows/release.yml', 'name: release\n');
  write(dir, '.compound-engineering/artifacts/solutions/ci/example.md', '# learning\n');
  write(dir, 'scripts/check-release-readiness.sh', '#!/usr/bin/env bash\n');
  write(dir, 'scripts/ci/release-tag-ownership.mjs', '// release gate mirror\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'metadata']);
  const result = evaluate({ root: dir });
  assert.equal(result.status, 0, result.message);
  assert.match(result.message, /reuse immutable v0\.3\.7/);
});

test('product source after the version tag requires a bump', (t) => {
  const dir = fixture(t);
  git(dir, ['tag', 'v0.3.7']);
  write(dir, 'packages/execution/src/index.js', 'export const a = 2;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'product']);
  const result = evaluate({ root: dir });
  assert.equal(result.status, 1);
  assert.match(result.message, /changed product source requires a version bump/);
  assert.match(result.message, /packages\/execution\/src\/index\.js/);
  assert.deepEqual(result.product, ['packages/execution/src/index.js']);
  const cli = spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /version bump/);
});

test('release metadata cannot hide changed runtime, build scripts or unknown paths', (t) => {
  for (const file of [
    'packages/gateway/src/server.mjs',
    'scripts/build-native-release-artifact.sh',
    'unclassified.txt',
  ]) {
    const dir = fixture(t);
    git(dir, ['tag', 'v0.3.7']);
    write(dir, '.github/workflows/release.yml', 'name: updated release readiness\n');
    write(dir, file, 'changed product input\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-qm', 'CI plus product']);
    const result = evaluate({ root: dir });
    assert.equal(result.status, 1, file);
    assert.deepEqual(result.product, [file]);
  }
});

test('a tag that is not an ancestor of the head fails closed', (t) => {
  const dir = fixture(t);
  git(dir, ['checkout', '-q', '-b', 'side']);
  write(dir, 'docs/RELEASE.md', '# side\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'side']);
  // The tag belongs to a commit that main does not contain.
  git(dir, ['tag', 'v0.3.7']);
  const result = evaluate({ root: dir, head: 'main' });
  assert.equal(result.status, 1);
  assert.match(result.message, /is not an ancestor/);
});

test('an exact tag match reports reuse without a diff', (t) => {
  const dir = fixture(t);
  git(dir, ['tag', 'v0.3.7']);
  const result = evaluate({ root: dir });
  assert.equal(result.status, 0);
  assert.match(result.message, /existing v0\.3\.7 matches/);
});

test('the allowlist mirrors the CI readiness shell case block', () => {
  // One behavioral contract, two implementations: drift here is silent until
  // readiness fails on main, which is the class this preflight exists to stop.
  const script = readFileSync(path.join(ROOT, 'scripts/check-release-readiness.sh'), 'utf8');
  const block = script.split('      case "$changed" in\n')[1].split('esac')[0];
  // Join the continued pattern list, then split the alternatives up to the
  // closing `)` of the case arm.
  const joined = block.replace(/\\\s*\n\s*/g, '').replace(/\s+/g, '');
  const patterns = joined.split(')')[0].split('|').filter(Boolean);
  assert.deepEqual([...RELEASE_METADATA_PATHS].sort(), patterns.sort());
  assert.equal(isReleaseMetadataPath('docs/adr/ADR-0099.md'), true);
  for (const metadata of [
    'README.md',
    '.gitignore',
    '.github/pull_request_template.md',
    '.github/ISSUE_TEMPLATE/config.yml',
  ]) {
    assert.equal(isReleaseMetadataPath(metadata), true, metadata);
  }
  assert.equal(isReleaseMetadataPath('scripts/ci/release-tag-ownership.mjs'), true);
  assert.equal(isReleaseMetadataPath('.compound-engineering/artifacts/solutions/ci/x.md'), true);
  assert.equal(isReleaseMetadataPath('packages/gateway/src/server.mjs'), false);
  assert.deepEqual(productChangesSinceTag(['docs/x.md', 'a.txt']), ['a.txt']);
});
