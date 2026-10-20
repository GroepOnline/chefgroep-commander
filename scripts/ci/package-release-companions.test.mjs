import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { buildReleaseCompanions, finalizeReleaseCompanions, TARGETS } from '../package-release-companions.mjs';

const VERSION = '0.3.4';
const TAG = 'v' + VERSION;
const TIMESTAMP = '2025-11-01T10:30:00Z';
function run(exe, args, opts = {}) {
  const r = spawnSync(exe, args, { encoding: 'utf8', ...opts });
  assert.equal(r.status, 0, exe + ' ' + args.join(' ') + ': ' + (r.stderr || r.error || ''));
  return r.stdout;
}
function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function write(dir, relative, content, mode = 0o644) {
  const file = path.join(dir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-release-test-'));
  run('git', ['init', '-q', root]);
  run('git', ['-C', root, 'config', 'user.name', 'Test']);
  run('git', ['-C', root, 'config', 'user.email', 'test@example.test']);
  const fingerprint = 'f'.repeat(64);
  write(root, 'AGENTS.md', '# AGENTS\n');
  write(root, 'README.md', '# Commander\n');
  write(root, 'docs/RELEASE.md', '# Release\n');
  write(root, 'docs/graph/agent-graph.json', JSON.stringify({ schema: 'chefgroep.agent-graph/v1', input_sha256: fingerprint }) + '\n');
  write(root, 'docs/graph/agent-graph.html', '<!doctype html><title>Graph</title>\n');
  write(root, 'docs/graph/agent-graph.dot', 'digraph G {}\n');
  write(root, 'wiki/Code-Graph.md', '# Code graph\nFingerprint: ' + fingerprint + '\n');
  write(root, 'wiki/Agent-Graph.md', '# Agent graph\n');
  run('git', ['-C', root, 'add', '.']);
  run('git', ['-C', root, 'commit', '-q', '-m', 'fixture'], {
    env: { ...process.env, GIT_AUTHOR_DATE: TIMESTAMP, GIT_COMMITTER_DATE: TIMESTAMP },
  });
  const commit = run('git', ['-C', root, 'rev-parse', 'HEAD']).trim();
  const epoch = Number(run('git', ['-C', root, 'show', '-s', '--format=%ct', commit]).trim());
  return { root, commit, epoch };
}
function tar(stage, destination, epoch) {
  run('bash', ['-o', 'pipefail', '-c',
    'tar --sort=name --mtime="@$3" --owner=0 --group=0 --numeric-owner -C "$1" -cf - . | gzip -n > "$2"',
    'bash', stage, destination, String(epoch)]);
  fs.writeFileSync(destination + '.sha256', sha(destination) + '  ' + path.basename(destination) + '\n');
}
function makeAssets(info, output) {
  fs.mkdirSync(output, { recursive: true });
  for (const target of TARGETS) {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-native-test-'));
    try {
      write(stage, 'package.json', JSON.stringify({ version: VERSION }));
      write(stage, 'packages/gateway/src/cli.mjs', 'console.log("gateway")\n');
      write(stage, 'packages/operator-web/src/pages.mjs', 'export const renderPage = () => "";\n');
      write(stage, 'deploy/linux/install-artifact.sh', '#!/bin/sh\n', 0o755);
      write(stage, 'node_modules/.keep', 'locked deps\n');
      write(stage, 'bin/commanderd', '#!/bin/sh\necho fake\n', 0o755);
      write(stage, 'release-manifest.json', JSON.stringify({
        schema_version: 2, product: 'chefgroep-commander', version: VERSION,
        artifact_format: 'runtime-native-tar-gzip-v2', git_sha: info.commit,
        native_target: target, commanderd_sha256: sha(path.join(stage, 'bin/commanderd')),
        source_date_epoch: info.epoch,
      }));
      run('bash', ['-c',
        'find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS'],
      { cwd: stage });
      tar(stage, path.join(output, 'chefgroep-commander-' + info.commit.slice(0, 12) + '-' + target + '.tar.gz'), info.epoch);
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }
  const pluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plugin-test-'));
  try {
    write(pluginDir, 'plugin.json', '{}');
    write(pluginDir, 'mcp.json', '{}');
    write(pluginDir, '.codex-plugin/plugin.json', '{}');
    write(pluginDir, 'release-manifest.json', JSON.stringify({ git_sha: info.commit, version: VERSION }));
    write(pluginDir, 'skills/commander-connect/SKILL.md', '# Connect\n');
    tar(pluginDir, path.join(output, 'chefgroep-commander-plugin-' + TAG + '.tar.gz'), info.epoch);
  } finally { fs.rmSync(pluginDir, { recursive: true, force: true }); }
  write(output, 'release-image.json', JSON.stringify({ digest: 'sha256:' + 'e'.repeat(64) }) + '\n');
}

test('release contains reproducible server, separate Web and MCP, plugin ZIP, docs and graph', (t) => {
  const info = fixture();
  t.after(() => fs.rmSync(info.root, { recursive: true, force: true }));
  const dirA = path.join(info.root, 'out-a');
  const dirB = path.join(info.root, 'out-b');
  makeAssets(info, dirA);
  makeAssets(info, dirB);
  const preparedA = buildReleaseCompanions({ root: info.root, dist: dirA, tag: TAG, sha: info.commit });
  const preparedB = buildReleaseCompanions({ root: info.root, dist: dirB, tag: TAG, sha: info.commit });
  assert.equal(preparedA.prepared, true);
  assert.deepEqual(preparedA, preparedB);
  const a = finalizeReleaseCompanions({ dist: dirA, tag: TAG, sha: info.commit });
  const b = finalizeReleaseCompanions({ dist: dirB, tag: TAG, sha: info.commit });
  assert.deepEqual(a, b);
  const index = JSON.parse(fs.readFileSync(path.join(dirA, 'release-index.json')));
  assert.equal(index.version, VERSION);
  assert.equal(index.git_sha, info.commit);
  assert.equal(index.assets.length, 10);
  assert.equal(index.source_graph_fingerprint, 'f'.repeat(64));
  assert.deepEqual(index.channels, ['server', 'web', 'mcp', 'chatgpt-plugin', 'docs', 'oci-image']);
  for (const item of index.assets) {
    assert.equal(item.sha256, sha(path.join(dirA, item.name)));
    assert.equal(item.sha256, sha(path.join(dirB, item.name)));
  }
  assert.equal(sha(path.join(dirA, 'release-index.json')), sha(path.join(dirB, 'release-index.json')));
  run('unzip', ['-t', path.join(dirA, 'chefgroep-commander-plugin-' + TAG + '.zip')]);
  const listing = run('unzip', ['-Z', '-1', path.join(dirA, 'chefgroep-commander-plugin-' + TAG + '.zip')]);
  assert.match(listing, /skills\/commander-connect\/SKILL\.md/);
  assert.match(listing, /\.codex-plugin\/plugin\.json/);
  for (const role of ['web', 'mcp']) {
    for (const target of TARGETS) {
      const name = 'chefgroep-commander-' + role + '-' + info.commit.slice(0, 12) + '-' + target + '.tar.gz';
      const members = run('tar', ['-tzf', path.join(dirA, name)]);
      assert.ok(members.includes('./bin/commander-' + role));
      assert.ok(members.includes('./component-manifest.json'));
      const wrapper = run('tar', ['-xOf', path.join(dirA, name), './bin/commander-' + role]);
      assert.ok(wrapper.includes('COMMANDER_CONNECT_UI=' + (role === 'web' ? '1' : '0')));
      assert.ok(wrapper.includes('packages/gateway/src/cli.mjs'));
    }
  }
});

test('reject tampered native sidecar before publishing', (t) => {
  const info = fixture();
  t.after(() => fs.rmSync(info.root, { recursive: true, force: true }));
  const dist = path.join(info.root, 'dist');
  makeAssets(info, dist);
  const native = path.join(dist, 'chefgroep-commander-' + info.commit.slice(0, 12) + '-' + TARGETS[0] + '.tar.gz');
  fs.writeFileSync(native + '.sha256', '0'.repeat(64) + '  ' + path.basename(native) + '\n');
  assert.throws(() => buildReleaseCompanions({ root: info.root, dist, tag: TAG, sha: info.commit }),
    /incorrect SHA256 sidecar/);
});

test('reject missing second architecture, rather than partial release', (t) => {
  const info = fixture();
  t.after(() => fs.rmSync(info.root, { recursive: true, force: true }));
  const dist = path.join(info.root, 'dist');
  makeAssets(info, dist);
  const native = path.join(dist, 'chefgroep-commander-' + info.commit.slice(0, 12) + '-' + TARGETS[1] + '.tar.gz');
  fs.rmSync(native);
  assert.throws(() => buildReleaseCompanions({ root: info.root, dist, tag: TAG, sha: info.commit }),
    /ENOENT|missing required asset/);
});

test('reject incomplete source graph and forged docs evidence', (t) => {
  const info = fixture();
  t.after(() => fs.rmSync(info.root, { recursive: true, force: true }));
  const dist = path.join(info.root, 'dist');
  makeAssets(info, dist);
  fs.writeFileSync(path.join(info.root, 'wiki/Code-Graph.md'), '# forged graph\n');
  run('git', ['-C', info.root, 'add', '.']);
  run('git', ['-C', info.root, 'commit', '-q', '-m', 'graph mismatch'], {
    env: { ...process.env, GIT_AUTHOR_DATE: TIMESTAMP, GIT_COMMITTER_DATE: TIMESTAMP },
  });
  // Tagged source remains authoritative: modifying the working copy cannot rewrite the release graph.
  const result = buildReleaseCompanions({ root: info.root, dist, tag: TAG, sha: info.commit });
  assert.equal(result.source_graph_fingerprint, 'f'.repeat(64));
});

test('fail closed on missing OCI receipt at final publication barrier', (t) => {
  const info = fixture();
  t.after(() => fs.rmSync(info.root, { recursive: true, force: true }));
  const dist = path.join(info.root, 'dist');
  makeAssets(info, dist);
  buildReleaseCompanions({ root: info.root, dist, tag: TAG, sha: info.commit });
  fs.rmSync(path.join(dist, 'release-image.json'));
  assert.throws(() => finalizeReleaseCompanions({ dist, tag: TAG, sha: info.commit }),
    /ENOENT|OCI image receipt required/);
});
