import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const installer = fs.readFileSync(new URL('../../deploy/linux/install-artifact.sh', import.meta.url), 'utf8');
const start = installer.indexOf('release_tree_metadata() {');
const end = installer.indexOf('\nnormalize_release_modes "$STAGE"', start);
const metadata = installer.slice(start, end);

test('release metadata batches stat while preserving path, type and permission identity', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-tree-metadata-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tree = path.join(dir, 'tree');
  const bin = path.join(dir, 'bin');
  const calls = path.join(dir, 'calls');
  fs.mkdirSync(tree); fs.mkdirSync(bin);
  for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(tree, `file-${i}`), '', { mode: 0o600 });
  const unusual = 'space tab\tnewline\nfile';
  fs.writeFileSync(path.join(tree, unusual), '', { mode: 0o700 });
  fs.symlinkSync('file-0', path.join(tree, 'link'));
  fs.writeFileSync(path.join(bin, 'stat'), '#!/bin/sh\necho call >> "$STAT_CALLS"\nexec /usr/bin/stat "$@"\n', { mode: 0o700 });
  const invoke = () => spawnSync('bash', ['-c', `set -euo pipefail\n${metadata}\nrelease_tree_metadata "$1"`, 'test', tree], {
    encoding: 'utf8', timeout: 10_000, env: { PATH: `${bin}:/usr/bin:/bin`, STAT_CALLS: calls },
  });
  const first = invoke();
  assert.equal(first.status, 0, first.stderr);
  assert.ok(fs.readFileSync(calls, 'utf8').trim().split('\n').length <= 3, 'metadata must not spawn stat per member');
  const fields = first.stdout.split('\0');
  fields.pop();
  const pairs = new Map();
  for (let i = 0; i < fields.length; i += 2) pairs.set(fields[i], parseInt(fields[i + 1], 16));
  assert.equal(pairs.size, 1003);
  assert.equal(pairs.get(unusual) & 0o777, 0o700);
  assert.equal(pairs.get('link') & 0o170000, 0o120000);
  fs.chmodSync(path.join(tree, 'file-0'), 0o700);
  fs.chmodSync(path.join(tree, unusual), 0o600);
  assert.notEqual(invoke().stdout, first.stdout, 'swapping equal permission counts must change the path-bound identity');
  fs.writeFileSync(path.join(bin, 'stat'), '#!/bin/sh\nexit 12\n', { mode: 0o700 });
  assert.notEqual(invoke().status, 0, 'failed metadata reads must not succeed');
});

test('release reuse refuses two failed metadata reads instead of comparing empty streams', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-tree-read-failure-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['staged', 'release']) fs.mkdirSync(path.join(dir, name));
  const functionStart = installer.indexOf('verify_release_reuse() {');
  const functionEnd = installer.indexOf('\nif [[ -d "$RELEASE" ]]', functionStart);
  const script = `set -euo pipefail\nPROFILE=source\nSHA=test\nSTAGE="$1/staged"\nrelease_tree_metadata() { return 42; }\n${installer.slice(functionStart, functionEnd)}\nverify_release_reuse "$1/release"`;
  const result = spawnSync('bash', ['-c', script, 'test', dir], { encoding: 'utf8', timeout: 5000 });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /release tree permissions differ/);
});
