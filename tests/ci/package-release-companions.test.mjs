import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import {
  buildReleaseCompanions,
  finalizeReleaseCompanions,
  TARGETS,
} from '../../scripts/package-release-companions.mjs';

const VERSION = '0.3.6',
  TAG = 'v' + VERSION;
const TIMESTAMP = '2025-11-01T10:30:00Z';
const IMAGE_DIGEST = 'sha256:' + 'e'.repeat(64);
function run(exe, args, opts = {}) {
  const r = spawnSync(exe, args, { encoding: 'utf8', ...opts });
  assert.equal(r.status, 0, exe + ': ' + (r.stderr || r.error || ''));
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
function sidecar(file) {
  fs.writeFileSync(file + '.sha256', sha(file) + '  ' + path.basename(file) + '\n');
}
function tar(stage, destination, epoch) {
  run('bash', [
    '-o',
    'pipefail',
    '-c',
    'tar --sort=name --mtime="@$3" --owner=0 --group=0 --numeric-owner -C "$1" -cf - . | gzip -n > "$2"',
    'bash',
    stage,
    destination,
    String(epoch),
  ]);
  sidecar(destination);
}
function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-release-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  run('git', ['init', '-q', root]);
  run('git', ['-C', root, 'config', 'user.name', 'Test']);
  run('git', ['-C', root, 'config', 'user.email', 'test@example.test']);
  write(root, 'package.json', JSON.stringify({ version: VERSION }));
  write(root, 'AGENTS.md', '# AGENTS\n');
  write(root, 'README.md', '# Commander\n');
  write(root, 'docs/RELEASE.md', '# Release\n');
  write(
    root,
    'docs/graph/agent-graph.json',
    JSON.stringify({ schema: 'chefgroep.agent-graph/v1', input_sha256: 'f'.repeat(64) })
  );
  write(root, 'docs/graph/agent-graph.html', '<!doctype html><title>Graph</title>\n');
  write(root, 'docs/graph/agent-graph.dot', 'digraph G {}\n');
  write(
    root,
    'wiki/Code-Graph.md',
    options.badGraph ? '# incorrect\n' : '# Graph ' + 'f'.repeat(64) + '\n'
  );
  write(root, 'wiki/Agent-Graph.md', '# Agent graph\n');
  if (options.docsLink) fs.symlinkSync('../README.md', path.join(root, 'docs/link'));
  run('git', ['-C', root, 'add', '.']);
  run('git', ['-C', root, 'commit', '-q', '-m', 'fixture'], {
    env: { ...process.env, GIT_AUTHOR_DATE: TIMESTAMP, GIT_COMMITTER_DATE: TIMESTAMP },
  });
  const commit = run('git', ['-C', root, 'rev-parse', 'HEAD']).trim();
  run('git', ['-C', root, 'tag', TAG]);
  const epoch = Number(run('git', ['-C', root, 'show', '-s', '--format=%ct', commit]).trim());
  const tree = run('git', ['-C', root, 'rev-parse', 'HEAD^{tree}']).trim();
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist);
  return { root, commit, epoch, tree, dist };
}
function nativeName(info, target = TARGETS[0]) {
  return 'chefgroep-commander-' + info.commit.slice(0, 12) + '-' + target + '.tar.gz';
}
function makeAssets(info, options = {}) {
  for (const target of TARGETS) {
    const stage = fs.mkdtempSync(path.join(info.root, 'native-'));
    try {
      write(stage, 'package.json', JSON.stringify({ version: options.packageVersion || VERSION }));
      write(stage, 'packages/gateway/src/cli.mjs', 'console.log("gateway")\n');
      write(stage, 'packages/operator-web/src/pages.mjs', 'export const renderPage = () => "";\n');
      write(stage, 'deploy/linux/install-artifact.sh', '#!/bin/sh\n', 0o755);
      write(stage, 'node_modules/.keep', 'locked deps\n');
      write(stage, 'node_modules/' + 'a'.repeat(120) + '/long-name.txt', 'GNU long name support\n');
      write(stage, 'bin/commanderd', '#!/bin/sh\necho fake\n', 0o755);
      write(
        stage,
        'release-manifest.json',
        JSON.stringify({
          schema_version: 2,
          product: 'chefgroep-commander',
          version: VERSION,
          artifact_format: 'runtime-native-tar-gzip-v2',
          git_sha: info.commit,
          git_tree: info.tree,
          native_target: target,
          commanderd_path: 'bin/commanderd',
          commanderd_sha256: sha(path.join(stage, 'bin/commanderd')),
          source_date_epoch: info.epoch,
          ...options.manifest,
        })
      );
      run(
        'bash',
        [
          '-c',
          'find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS',
        ],
        { cwd: stage }
      );
      if (options.checksums) options.checksums(stage);
      tar(stage, path.join(info.dist, nativeName(info, target)), info.epoch);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  const stage = fs.mkdtempSync(path.join(info.root, 'plugin-'));
  try {
    write(stage, 'plugin.json', '{}');
    write(stage, 'mcp.json', '{}');
    write(stage, '.codex-plugin/plugin.json', '{}');
    write(
      stage,
      'release-manifest.json',
      JSON.stringify({
        schema_version: 1,
        product: 'chefgroep-commander',
        artifact_format: 'agent-plugin-v1',
        git_sha: info.commit,
        version: VERSION,
        ...options.plugin,
      })
    );
    write(stage, 'skills/commander-connect/SKILL.md', '# Connect\n');
    tar(stage, path.join(info.dist, 'chefgroep-commander-plugin-' + TAG + '.tar.gz'), info.epoch);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  write(
    info.dist,
    'release-image.json',
    JSON.stringify({
      schema_version: 1,
      image: 'ghcr.io/groeponline/chefgroep-commander',
      tag: TAG,
      source_sha: info.commit,
      digest: IMAGE_DIGEST,
      platforms: ['linux/amd64', 'linux/arm64'],
      amd64_runtime_probe: true,
      arm64_image_runtime_probe: true,
      native_artifacts_reused: true,
    })
  );
}
function prepare(info, overrides = {}) {
  return buildReleaseCompanions({
    root: info.root,
    dist: info.dist,
    tag: TAG,
    sha: info.commit,
    ...overrides,
  });
}
function finalize(info, overrides = {}) {
  return finalizeReleaseCompanions({
    root: info.root,
    dist: info.dist,
    tag: TAG,
    sha: info.commit,
    imageDigest: IMAGE_DIGEST,
    ...overrides,
  });
}
function noOutputs(info) {
  assert.equal(
    fs.readdirSync(info.dist).some((n) => /-web-|-mcp-|-docs-|\.zip$|release-index/.test(n)),
    false
  );
}
// Build hostile headers directly, without relying on tar to sanitize the fixture.
function rawTar(entries) {
  const blocks = [];
  for (const { name, type = '0', link = '', data = '' } of entries) {
    const payload = Buffer.from(data),
      h = Buffer.alloc(512);
    h.write(name, 0, 100);
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(payload.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.fill(32, 148, 156);
    h.write(type, 156);
    h.write(link, 157, 100);
    h.write('ustar\0', 257);
    h.write('00', 263);
    h.write(
      h
        .reduce((n, b) => n + b, 0)
        .toString(8)
        .padStart(6, '0') + '\0 ',
      148
    );
    blocks.push(h, payload, Buffer.alloc((512 - (payload.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
function pax(key, value) {
  const body = ' ' + key + '=' + value + '\n';
  let length = body.length + 1;
  while (String(length).length + body.length !== length)
    length = String(length).length + body.length;
  return String(length) + body;
}

test('reproducible offline matrix preserves runtime, plugin ZIP and exact-source graph', (t) => {
  const a = fixture(t),
    b = { ...a, dist: path.join(a.root, 'other') };
  fs.mkdirSync(b.dist);
  makeAssets(a);
  makeAssets(b);
  assert.deepEqual(prepare(a), prepare(b));
  assert.deepEqual(finalize(a), finalize(b));
  const index = JSON.parse(fs.readFileSync(path.join(a.dist, 'release-index.json')));
  assert.equal(index.version, VERSION);
  assert.equal(index.git_sha, a.commit);
  assert.equal(index.assets.length, 10);
  assert.equal(index.source_graph_fingerprint, 'f'.repeat(64));
  assert.equal(index.image.digest, IMAGE_DIGEST);
  for (const item of index.assets) {
    assert.equal(item.sha256, sha(path.join(a.dist, item.name)));
    assert.equal(item.sha256, sha(path.join(b.dist, item.name)));
  }
  assert.equal(
    sha(path.join(a.dist, 'release-index.json')),
    sha(path.join(b.dist, 'release-index.json'))
  );
  const zip = path.join(a.dist, 'chefgroep-commander-plugin-' + TAG + '.zip');
  run('unzip', ['-t', zip]);
  assert.match(run('unzip', ['-Z', '-1', zip]), /\.codex-plugin\/plugin\.json/);
  for (const role of ['web', 'mcp'])
    for (const target of TARGETS) {
      const archive = path.join(
        a.dist,
        'chefgroep-commander-' + role + '-' + a.commit.slice(0, 12) + '-' + target + '.tar.gz'
      );
      const wrapper = run('tar', ['-xOf', archive, './bin/commander-' + role]);
      assert.match(wrapper, /packages\/gateway\/src\/cli\.mjs/);
      assert.ok(wrapper.includes('COMMANDER_CONNECT_UI=' + (role === 'web' ? '1' : '0')));
      assert.equal(
        run('tar', ['-tzf', archive]).includes(
          './bin/commander-' + (role === 'mcp' ? 'web' : 'mcp')
        ),
        false
      );
    }
});

const attacks = {
  traversal: [{ name: '../escape', data: 'escape' }],
  absolute: [{ name: '/tmp/commander-escape', data: 'escape' }],
  symlink: [
    { name: 'jump', type: '2', link: '/tmp' },
    { name: 'jump/escape', data: 'escape' },
  ],
  hardlink: [{ name: 'jump', type: '1', link: '/etc/passwd' }],
  fifo: [{ name: 'pipe', type: '6' }],
  duplicate: [
    { name: 'same', data: 'one' },
    { name: './same', data: 'two' },
  ],
  conflict: [
    { name: 'file', data: 'one' },
    { name: 'file/child', data: 'two' },
  ],
  newline: [{ name: 'bad\nname', data: 'escape' }],
  backslash: [{ name: 'bad\\name', data: 'escape' }],
  'GNU long traversal': [
    { name: '././@LongLink', type: 'L', data: '../escape\0' },
    { name: 'safe', data: 'escape' },
  ],
  'PAX traversal': [
    { name: 'PaxHeader', type: 'x', data: pax('path', '../escape') },
    { name: 'safe', data: 'escape' },
  ],
  'PAX link': [
    { name: 'PaxHeader', type: 'x', data: pax('linkpath', '/tmp') },
    { name: 'safe', type: '2', link: 'safe' },
  ],
};
for (const [name, entries] of Object.entries(attacks))
  test('reject hostile archive before extraction: ' + name, (t) => {
    const info = fixture(t);
    makeAssets(info);
    const realTar = run('bash', ['-c', 'type -P tar']).trim();
    const marker = path.join(info.root, 'extraction-attempted');
    const bin = path.join(info.root, 'bin');
    fs.mkdirSync(bin);
    write(
      bin,
      'tar',
      '#!/bin/sh\nfor arg do\n' +
        '  case "$arg" in --extract|-*x*) : > "' +
        marker +
        '";; esac\ndone\n' +
        'exec "' +
        realTar +
        '" "$@"\n',
      0o755
    );
    const previousPath = process.env.PATH;
    process.env.PATH = bin + path.delimiter + previousPath;
    t.after(() => {
      process.env.PATH = previousPath;
    });
    const file = path.join(info.dist, nativeName(info));
    fs.writeFileSync(file, rawTar(entries));
    sidecar(file);
    assert.throws(() => prepare(info), /archive|tar failed/);
    noOutputs(info);
    assert.equal(fs.existsSync(marker), false, 'hostile archive must never reach extraction');
  });

for (const [name, options, error] of [
  ['SHA', { manifest: { git_sha: 'a'.repeat(40) } }, /identity mismatch/],
  ['tree', { manifest: { git_tree: 'a'.repeat(40) } }, /identity mismatch/],
  ['epoch', { manifest: { source_date_epoch: 1 } }, /identity mismatch/],
  ['target', { manifest: { native_target: 'foreign' } }, /identity mismatch/],
  ['binary digest', { manifest: { commanderd_sha256: '0'.repeat(64) } }, /binary checksum/],
  ['runtime version', { packageVersion: '0.3.4' }, /package version/],
  ['plugin SHA', { plugin: { git_sha: 'a'.repeat(40) } }, /plugin source/],
  ['plugin version', { plugin: { version: '0.3.4' } }, /plugin source/],
  [
    'checksum traversal',
    { checksums: (stage) => write(stage, 'SHA256SUMS', '0'.repeat(64) + '  ../outside\n') },
    /unsafe archive path/,
  ],
  [
    'uncovered files',
    { checksums: (stage) => write(stage, 'uncovered', 'uncovered') },
    /SHA256SUMS/,
  ],
])
  test('fail closed on ' + name + ' mismatch', (t) => {
    const info = fixture(t);
    makeAssets(info, options);
    assert.throws(() => prepare(info), error);
    noOutputs(info);
  });

test('reject modified sidecar and missing architecture', (t) => {
  const info = fixture(t);
  makeAssets(info);
  const file = path.join(info.dist, nativeName(info));
  fs.writeFileSync(file + '.sha256', '0'.repeat(64) + '  ' + path.basename(file) + '\n');
  assert.throws(() => prepare(info), /sidecar/);
  noOutputs(info);
  sidecar(file);
  fs.unlinkSync(path.join(info.dist, nativeName(info, TARGETS[1])));
  assert.throws(() => prepare(info), /exactly two native/);
  noOutputs(info);
});
test('tag, immutable version SSOT, and source graph are authoritative', (t) => {
  const info = fixture(t);
  makeAssets(info);
  assert.throws(() => prepare(info, { sha: '0'.repeat(40) }), /tag does not bind/);
  run('git', ['-C', info.root, 'tag', 'v0.3.4']);
  assert.throws(() => prepare(info, { tag: 'v0.3.4' }), /version SSOT/);
  write(info.root, 'wiki/Code-Graph.md', '# dirty worktree must not affect immutable docs\n');
  assert.equal(prepare(info).source_graph_fingerprint, 'f'.repeat(64));
});
test('reject bad immutable graph without partial outputs', (t) => {
  const info = fixture(t, { badGraph: true });
  makeAssets(info);
  assert.throws(() => prepare(info), /source graph mismatch/);
  noOutputs(info);
});
test('reject symlink in immutable docs and plugin inputs', (t) => {
  const info = fixture(t, { docsLink: true });
  makeAssets(info);
  assert.throws(() => prepare(info), /unsupported archive entry/);
  noOutputs(info);
  const other = fixture(t);
  makeAssets(other);
  const plugin = path.join(other.dist, 'chefgroep-commander-plugin-' + TAG + '.tar.gz');
  fs.writeFileSync(plugin, rawTar([{ name: 'plugin.json', type: '2', link: '/etc/passwd' }]));
  sidecar(plugin);
  assert.throws(() => prepare(other), /unsupported archive entry/);
  noOutputs(other);
});
test('copy failure after earlier outputs leaves no companions and allows clean retry', (t) => {
  const info = fixture(t);
  makeAssets(info);
  const copy = fs.copyFileSync;
  let published = 0;
  fs.copyFileSync = (...args) => {
    if (args[1].startsWith(info.dist + path.sep) && ++published === 4) {
      throw new Error('injected fourth-copy failure');
    }
    return copy(...args);
  };
  try {
    assert.throws(() => prepare(info), /injected fourth-copy failure/);
  } finally {
    fs.copyFileSync = copy;
  }
  assert.ok(published >= 4, 'the failure must occur after prior copies');
  noOutputs(info);
  assert.equal(
    fs.readdirSync(info.dist).some((n) => n.startsWith('.companions-')),
    false
  );
  assert.equal(prepare(info).prepared, true, 'retry reuses unchanged verified inputs');
});

test('publication failure after several links rolls back only its own outputs', (t) => {
  const info = fixture(t);
  makeAssets(info);
  const link = fs.linkSync;
  let installed = 0;
  fs.linkSync = (...args) => {
    if (args[1].startsWith(info.dist + path.sep) && ++installed === 4) {
      throw new Error('injected fourth-link failure');
    }
    return link(...args);
  };
  try {
    assert.throws(() => prepare(info), /injected fourth-link failure/);
  } finally {
    fs.linkSync = link;
  }
  assert.equal(installed, 4);
  noOutputs(info);
  assert.equal(
    fs.readdirSync(info.dist).some((n) => n.startsWith('.companions-')),
    false
  );
  assert.equal(prepare(info).prepared, true);
});

test('existing output and dangling symlink are never overwritten', (t) => {
  const info = fixture(t);
  makeAssets(info);
  const file = path.join(info.dist, 'chefgroep-commander-plugin-' + TAG + '.zip');
  fs.symlinkSync('missing', file);
  assert.throws(() => prepare(info), /refusing overwrite/);
  assert.equal(fs.readlinkSync(file), 'missing');
});

for (const suffix of ['', '.sha256']) {
  test(`release ${suffix ? 'sidecar' : 'archive'} FIFO fails closed without blocking`, (t) => {
    const info = fixture(t);
    makeAssets(info);
    const file = path.join(info.dist, nativeName(info)) + suffix;
    fs.unlinkSync(file);
    run('mkfifo', [file]);
    const module = new URL('../../scripts/package-release-companions.mjs', import.meta.url).href;
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { buildReleaseCompanions } from ${JSON.stringify(module)};
      buildReleaseCompanions(${JSON.stringify({ root: info.root, dist: info.dist, tag: TAG, sha: info.commit })});
    `,
      ],
      { encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL' }
    );
    assert.notEqual(result.error?.code, 'ETIMEDOUT', 'opening a FIFO must not block');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /regular bounded file required/);
    noOutputs(info);
  });
}

test('archive input symlinks fail closed', (t) => {
  const info = fixture(t);
  makeAssets(info);
  const file = path.join(info.dist, nativeName(info));
  const moved = path.join(info.root, 'original.tar.gz');
  fs.renameSync(file, moved);
  fs.symlinkSync(moved, file);
  assert.throws(() => prepare(info), /ELOOP/);
  noOutputs(info);
});
test('ambient tar options cannot change validated archive semantics', (t) => {
  const info = fixture(t);
  makeAssets(info);
  const previous = process.env.TAR_OPTIONS;
  process.env.TAR_OPTIONS = '--transform=s,release-manifest.json,forged.json,';
  t.after(() => {
    if (previous === undefined) delete process.env.TAR_OPTIONS;
    else process.env.TAR_OPTIONS = previous;
  });
  assert.equal(prepare(info).prepared, true);
});

test('child archive tools do not inherit service-secret environment', (t) => {
  const info = fixture(t);
  makeAssets(info);
  const realTar = run('bash', ['-c', 'type -P tar']).trim();
  const bin = path.join(info.root, 'bin');
  fs.mkdirSync(bin);
  const marker = path.join(info.root, 'secret-leaked');
  write(
    bin,
    'tar',
    '#!/bin/sh\n' +
      'if [ "${COMMANDER_BUNDLE_TEST_SECRET+x}" = x ]; then : > "' +
      marker +
      '"; fi\n' +
      'exec "' +
      realTar +
      '" "$@"\n',
    0o755
  );
  const previousPath = process.env.PATH;
  const previousSecret = process.env.COMMANDER_BUNDLE_TEST_SECRET;
  process.env.PATH = bin + path.delimiter + previousPath;
  process.env.COMMANDER_BUNDLE_TEST_SECRET = 'fixture-not-a-real-credential';
  t.after(() => {
    process.env.PATH = previousPath;
    if (previousSecret === undefined) delete process.env.COMMANDER_BUNDLE_TEST_SECRET;
    else process.env.COMMANDER_BUNDLE_TEST_SECRET = previousSecret;
  });
  assert.equal(prepare(info).prepared, true);
  assert.equal(fs.existsSync(marker), false);
});

const badReceipts = {
  empty: {},
  SHA: { source_sha: 'a'.repeat(40) },
  tag: { tag: 'v0.3.4' },
  digest: { digest: 'sha256:' + 'd'.repeat(64) },
  malformedDigest: { digest: 'latest' },
  image: { image: 'https://user:password@example.test/image' },
  platforms: { platforms: ['linux/amd64'] },
  duplicatePlatform: { platforms: ['linux/amd64', 'linux/amd64'] },
  probe: { amd64_runtime_probe: false },
  nativeReuse: { native_artifacts_reused: false },
};
for (const [name, patch] of Object.entries(badReceipts))
  test('reject unbound OCI receipt: ' + name, (t) => {
    const info = fixture(t);
    makeAssets(info);
    prepare(info);
    const file = path.join(info.dist, 'release-image.json'),
      receipt = JSON.parse(fs.readFileSync(file));
    fs.writeFileSync(file, JSON.stringify(name === 'empty' ? {} : { ...receipt, ...patch }));
    assert.throws(() => finalize(info), /OCI receipt/);
    assert.equal(fs.existsSync(path.join(info.dist, 'release-index.json')), false);
  });
test('require independently supplied digest and OCI receipt', (t) => {
  const info = fixture(t);
  makeAssets(info);
  prepare(info);
  assert.throws(
    () => finalize(info, { imageDigest: undefined }),
    /independently verified OCI digest/
  );
  fs.unlinkSync(path.join(info.dist, 'release-image.json'));
  assert.throws(() => finalize(info), /ENOENT/);
});
for (const kind of ['web', 'docs', 'zip'])
  test('finalize rejects rehashed forged derivative: ' + kind, (t) => {
    const info = fixture(t);
    makeAssets(info);
    prepare(info);
    const name = fs
      .readdirSync(info.dist)
      .find((n) =>
        kind === 'zip' ? n.endsWith('.zip') : n.includes('-' + kind + '-') && n.endsWith('.tar.gz')
      );
    const file = path.join(info.dist, name);
    fs.appendFileSync(file, 'forged');
    sidecar(file);
    assert.throws(() => finalize(info), /differs from verified source/);
    assert.equal(fs.existsSync(path.join(info.dist, 'release-index.json')), false);
  });
test('CLI rejects duplicate and unknown options', () => {
  for (const args of [['--mode=prepare', '--mode=finalize'], ['--unknown=value']]) {
    const result = spawnSync(
      process.execPath,
      [new URL('../../scripts/package-release-companions.mjs', import.meta.url).pathname, ...args],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unknown or duplicate/);
  }
});
