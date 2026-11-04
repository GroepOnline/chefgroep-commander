#!/usr/bin/env node
// Optional offline derivatives of already verified release inputs. Never publishes.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TARGETS = Object.freeze(['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu']);
const ROLES = ['web', 'mcp'];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;

function ensure(condition, reason) {
  if (!condition) throw new Error(reason);
}
function read(file) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  );
  try {
    const stat = fs.fstatSync(fd);
    ensure(
      stat.isFile() && stat.size <= MAX_ARCHIVE_BYTES,
      'regular bounded file required: ' + file
    );
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function json(file) {
  return JSON.parse(read(file).toString('utf8'));
}
function hash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
function digest(file) {
  return hash(read(file));
}
function run(exe, args, options = {}) {
  const result = spawnSync(exe, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: os.tmpdir(),
      LC_ALL: 'C',
      TZ: 'UTC',
      TAR_OPTIONS: '',
      GZIP: '',
    },
    ...options,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      exe +
        ' failed: ' +
        (result.error?.message || result.stderr || result.status).toString().slice(0, 1400)
    );
  }
  return result.stdout || '';
}
function absent(file) {
  try {
    fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('refusing overwrite: ' + path.basename(file));
}
function sidecar(file) {
  fs.writeFileSync(file + '.sha256', digest(file) + '  ' + path.basename(file) + '\n', {
    flag: 'wx',
  });
}
function verifiedBytes(file) {
  const bytes = read(file);
  ensure(
    read(file + '.sha256')
      .toString('utf8')
      .trim() ===
      hash(bytes) + '  ' + path.basename(file),
    'incorrect SHA256 sidecar: ' + path.basename(file)
  );
  return bytes;
}
function safePath(name, directory = false) {
  ensure(
    !/[\\\x00-\x1f\x7f]/.test(name) && !name.startsWith('/') && !/^[A-Za-z]:/.test(name),
    'unsafe archive path'
  );
  const relative = name.replace(/^\.\//, '').replace(directory ? /\/$/ : /$^/, '');
  if (directory && (relative === '' || relative === '.')) return '';
  ensure(
    relative && relative.split('/').every((part) => part && part !== '.' && part !== '..'),
    'unsafe archive path'
  );
  return relative;
}
// GNU tar resolves GNU long names and PAX path overrides for BOTH operations.
// Reject every link/special type and ambiguous escaped name before extracting
// the same private snapshot. No untrusted path reaches tar's extraction first.
function unpack(bytes, destination) {
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-archive-'));
  const archive = path.join(holder, 'input.tar');
  try {
    fs.writeFileSync(archive, bytes, { flag: 'wx', mode: 0o600 });
    const listing = run('tar', [
      '--list',
      '--verbose',
      '--numeric-owner',
      '--full-time',
      '--quoting-style=escape',
      '--file',
      archive,
    ]);
    const seen = new Map();
    let total = 0;
    for (const line of listing.trimEnd().split('\n')) {
      const match = line.match(
        /^([-d])[rwxstST-]{9} \d+\/\d+\s+(\d+) \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} (.+)$/
      );
      ensure(match, 'unsupported archive entry (links and special files refused)');
      const directory = match[1] === 'd';
      const name = safePath(match[3], directory);
      ensure(!seen.has(name), 'duplicate archive path');
      seen.set(name, directory);
      total += Number(match[2]);
      ensure(
        Number.isSafeInteger(total) && total <= MAX_ARCHIVE_BYTES && seen.size <= 100000,
        'archive expanded size/count limit exceeded'
      );
    }
    for (const name of seen.keys()) {
      let parent = path.posix.dirname(name);
      while (parent !== '.') {
        ensure(!seen.has(parent) || seen.get(parent), 'archive file/directory conflict');
        parent = path.posix.dirname(parent);
      }
    }
    ensure(fs.readdirSync(destination).length === 0, 'archive destination must be empty');
    run('tar', [
      '--extract',
      '--file',
      archive,
      '--directory',
      destination,
      '--no-same-owner',
      '--no-same-permissions',
      '--keep-old-files',
    ]);
  } finally {
    fs.rmSync(holder, { recursive: true, force: true });
  }
}
function files(stage, relative = '') {
  return fs
    .readdirSync(path.join(stage, relative), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((item) => {
      const name = path.posix.join(relative, item.name);
      safePath(name);
      ensure(item.isDirectory() || item.isFile(), 'links/special files refused: ' + name);
      return item.isDirectory() ? files(stage, name) : [name];
    });
}
function checksums(stage, verify = false) {
  const names = files(stage).filter((name) => name !== 'SHA256SUMS');
  if (verify) {
    const listed = new Map();
    for (const line of read(path.join(stage, 'SHA256SUMS'))
      .toString('utf8')
      .trimEnd()
      .split('\n')) {
      const match = line.match(/^([0-9a-f]{64})  (.+)$/);
      ensure(match, 'invalid SHA256SUMS entry');
      const name = safePath(match[2]);
      ensure(!listed.has(name), 'duplicate checksum path');
      listed.set(name, match[1]);
    }
    ensure(
      names.length === listed.size &&
        names.every((name) => listed.get(name) === digest(path.join(stage, name))),
      'incomplete or incorrect SHA256SUMS'
    );
  } else {
    fs.writeFileSync(
      path.join(stage, 'SHA256SUMS'),
      names.map((name) => digest(path.join(stage, name)) + '  ./' + name + '\n').join('')
    );
  }
}
function tarStage(stage, output, epoch) {
  absent(output);
  absent(output + '.sha256');
  run('bash', [
    '-o',
    'pipefail',
    '-c',
    'tar --sort=name --mtime="@$3" --owner=0 --group=0 --numeric-owner -C "$1" -cf - . | gzip -n > "$2"',
    'bash',
    stage,
    output,
    String(epoch),
  ]);
  sidecar(output);
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function writePluginZip(stage, output, epoch) {
  absent(output);
  absent(output + '.sha256');
  const date = new Date(epoch * 1000),
    year = date.getUTCFullYear();
  ensure(year >= 1980 && year <= 2107, 'ZIP time not representable');
  const dateBits = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const timeBits =
    (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  const localBlocks = [],
    centralBlocks = [],
    names = files(stage);
  let offset = 0;
  ensure(names.length > 0 && names.length < 65536, 'ZIP entry count invalid');
  for (const name of names) {
    const filename = Buffer.from(name),
      data = read(path.join(stage, name)),
      crc = crc32(data);
    const local = Buffer.alloc(30),
      central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(timeBits, 10);
    local.writeUInt16LE(dateBits, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(timeBits, 12);
    central.writeUInt16LE(dateBits, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    localBlocks.push(local, filename, data);
    centralBlocks.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(
    centralBlocks.reduce((n, part) => n + part.length, 0),
    12
  );
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(output, Buffer.concat([...localBlocks, ...centralBlocks, end]), { flag: 'wx' });
  sidecar(output);
}
function sourceIdentity(root, tag, sha) {
  ensure(/^v\d+\.\d+\.\d+$/.test(tag || ''), 'versioned release tag required');
  ensure(/^[0-9a-f]{40}$/.test(sha || ''), 'exact full source SHA required');
  ensure(
    run('git', ['-C', root, 'rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}']).trim() ===
      sha,
    'tag does not bind exact source SHA'
  );
  const version = tag.slice(1);
  ensure(
    JSON.parse(run('git', ['-C', root, 'show', sha + ':package.json'])).version === version,
    'tag differs from source version SSOT'
  );
  const epoch = Number(run('git', ['-C', root, 'show', '-s', '--format=%ct', sha]).trim());
  ensure(Number.isSafeInteger(epoch) && epoch > 0, 'source epoch missing');
  return { version, epoch, tree: run('git', ['-C', root, 'rev-parse', sha + '^{tree}']).trim() };
}
function nativeName(sha, target) {
  return 'chefgroep-commander-' + sha.slice(0, 12) + '-' + target + '.tar.gz';
}
function profileName(sha, target, role) {
  return 'chefgroep-commander-' + role + '-' + sha.slice(0, 12) + '-' + target + '.tar.gz';
}
function companionNames(tag, sha) {
  return [
    ...TARGETS.flatMap((target) => ROLES.map((role) => profileName(sha, target, role))),
    'chefgroep-commander-plugin-' + tag + '.zip',
    'chefgroep-commander-docs-' + tag + '.tar.gz',
  ];
}
function nativeIdentity(stage, identity, sha, target) {
  checksums(stage, true);
  const m = json(path.join(stage, 'release-manifest.json'));
  ensure(
    m.schema_version === 2 &&
      m.product === 'chefgroep-commander' &&
      m.artifact_format === 'runtime-native-tar-gzip-v2' &&
      m.version === identity.version &&
      m.git_sha === sha &&
      m.git_tree === identity.tree &&
      m.native_target === target &&
      m.source_date_epoch === identity.epoch &&
      m.commanderd_path === 'bin/commanderd',
    'native release identity mismatch for ' + target
  );
  ensure(
    digest(path.join(stage, 'bin/commanderd')) === m.commanderd_sha256,
    'native binary checksum mismatch'
  );
  ensure(
    (fs.statSync(path.join(stage, 'bin/commanderd')).mode & 0o111) !== 0,
    'native binary must be executable'
  );
  ensure(
    json(path.join(stage, 'package.json')).version === identity.version,
    'runtime package version mismatch'
  );
  for (const name of [
    'packages/gateway/src/cli.mjs',
    'packages/operator-web/src/pages.mjs',
    'deploy/linux/install-artifact.sh',
  ])
    read(path.join(stage, name));
}

// Stage on the destination filesystem, verify the complete set, then install
// with no-clobber hardlinks. A failed install removes only links created here,
// leaving the verified inputs untouched so the same release can be retried.
function publishCompanions(dist, prepared, outputs) {
  const stage = fs.mkdtempSync(path.join(dist, '.companions-'));
  const names = outputs.flatMap((name) => [name, name + '.sha256']);
  const installed = [];
  try {
    for (const name of names) {
      fs.copyFileSync(
        path.join(prepared, name),
        path.join(stage, name),
        fs.constants.COPYFILE_EXCL
      );
    }
    for (const name of outputs) verifiedBytes(path.join(stage, name));
    for (const name of names) {
      fs.linkSync(path.join(stage, name), path.join(dist, name));
      installed.push(name);
    }
  } catch (error) {
    const rollbackErrors = [];
    for (const name of installed.reverse()) {
      try {
        const source = fs.statSync(path.join(stage, name));
        const target = fs.lstatSync(path.join(dist, name));
        if (source.dev === target.dev && source.ino === target.ino) {
          fs.unlinkSync(path.join(dist, name));
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError([error, ...rollbackErrors], 'companion rollback incomplete');
    }
    throw error;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export function buildReleaseCompanions({ root = ROOT, dist, tag, sha } = {}) {
  const identity = sourceIdentity(root, tag, sha),
    { version, epoch } = identity;
  ensure(typeof dist === 'string' && fs.lstatSync(dist).isDirectory(), 'dist directory required');
  const inputs = [
    ...TARGETS.map((target) => nativeName(sha, target)),
    'chefgroep-commander-plugin-' + tag + '.tar.gz',
  ];
  ensure(
    JSON.stringify(
      fs
        .readdirSync(dist)
        .filter((n) => n.endsWith('.tar.gz'))
        .sort()
    ) === JSON.stringify([...inputs].sort()),
    'expected exactly two native archives and one plugin archive'
  );
  const outputs = companionNames(tag, sha);
  for (const name of outputs) {
    absent(path.join(dist, name));
    absent(path.join(dist, name + '.sha256'));
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-companions-'));
  try {
    for (const target of TARGETS) {
      const stage = path.join(temp, target);
      fs.mkdirSync(stage);
      unpack(verifiedBytes(path.join(dist, nativeName(sha, target))), stage);
      nativeIdentity(stage, identity, sha, target);
      for (const role of ROLES) {
        const entrypoint = 'bin/commander-' + role;
        fs.writeFileSync(
          path.join(stage, entrypoint),
          '#!/bin/sh\nset -eu\n' +
            'ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\n' +
            'export COMMANDER_CONNECT_UI=' +
            (role === 'web' ? '1' : '0') +
            '\n' +
            (role === 'mcp' ? 'export COMMANDER_APP_UI=0\n' : '') +
            'exec node "$ROOT/packages/gateway/src/cli.mjs" "$@"\n',
          { flag: 'wx', mode: 0o755 }
        );
        fs.writeFileSync(
          path.join(stage, 'component-manifest.json'),
          JSON.stringify(
            {
              schema_version: 1,
              product: 'chefgroep-commander',
              role,
              version,
              git_sha: sha,
              native_target: target,
              native_release_artifact: nativeName(sha, target),
              native_archive_sha256: digest(path.join(dist, nativeName(sha, target))),
              entrypoint,
              deployment_state: 'NOT_DEPLOYED',
            },
            null,
            2
          ) + '\n',
          { flag: 'wx' }
        );
        checksums(stage);
        tarStage(stage, path.join(temp, profileName(sha, target, role)), epoch);
        fs.unlinkSync(path.join(stage, entrypoint));
        fs.unlinkSync(path.join(stage, 'component-manifest.json'));
      }
    }
    const pluginRoot = path.join(temp, 'plugin');
    fs.mkdirSync(pluginRoot);
    unpack(verifiedBytes(path.join(dist, inputs.at(-1))), pluginRoot);
    const plugin = json(path.join(pluginRoot, 'release-manifest.json'));
    ensure(
      plugin.schema_version === 1 &&
        plugin.product === 'chefgroep-commander' &&
        plugin.artifact_format === 'agent-plugin-v1' &&
        plugin.git_sha === sha &&
        plugin.version === version,
      'plugin source/version identity mismatch'
    );
    for (const file of ['plugin.json', 'mcp.json', '.codex-plugin/plugin.json'])
      read(path.join(pluginRoot, file));
    writePluginZip(
      pluginRoot,
      path.join(temp, 'chefgroep-commander-plugin-' + tag + '.zip'),
      epoch
    );
    const docsDir = path.join(temp, 'docs');
    fs.mkdirSync(docsDir);
    unpack(
      run('git', ['-C', root, 'archive', sha, '--', 'docs', 'wiki', 'README.md', 'AGENTS.md'], {
        encoding: null,
      }),
      docsDir
    );
    const graph = json(path.join(docsDir, 'docs/graph/agent-graph.json'));
    ensure(
      graph.schema === 'chefgroep.agent-graph/v1' &&
        /^[0-9a-f]{64}$/.test(graph.input_sha256 || ''),
      'graph fingerprint invalid'
    );
    for (const file of [
      'docs/graph/agent-graph.html',
      'docs/graph/agent-graph.dot',
      'wiki/Agent-Graph.md',
      'docs/RELEASE.md',
    ])
      read(path.join(docsDir, file));
    ensure(
      read(path.join(docsDir, 'wiki/Code-Graph.md')).toString('utf8').includes(graph.input_sha256),
      'source graph mismatch'
    );
    fs.writeFileSync(
      path.join(docsDir, 'release-docs-manifest.json'),
      JSON.stringify(
        {
          schema_version: 1,
          product: 'chefgroep-commander',
          version,
          git_sha: sha,
          source_date_epoch: epoch,
          graph_input_sha256: graph.input_sha256,
          source_evidence_only: true,
        },
        null,
        2
      ) + '\n',
      { flag: 'wx' }
    );
    tarStage(docsDir, path.join(temp, 'chefgroep-commander-docs-' + tag + '.tar.gz'), epoch);
    publishCompanions(dist, temp, outputs);
    return {
      prepared: true,
      version,
      git_sha: sha,
      targets: [...TARGETS],
      profiles: outputs.filter((n) => n.endsWith('.tar.gz') && !n.includes('-docs-')),
      source_graph_fingerprint: graph.input_sha256,
    };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function finalizeReleaseCompanions({ root = ROOT, dist, tag, sha, imageDigest } = {}) {
  const { version, epoch } = sourceIdentity(root, tag, sha);
  ensure(typeof dist === 'string' && fs.lstatSync(dist).isDirectory(), 'dist directory required');
  ensure(
    /^sha256:[0-9a-f]{64}$/.test(imageDigest || ''),
    'independently verified OCI digest required'
  );
  const image = json(path.join(dist, 'release-image.json'));
  ensure(
    image?.schema_version === 1 &&
      image.source_sha === sha &&
      image.tag === tag &&
      /^ghcr\.io\/[a-z0-9._-]+\/[a-z0-9._-]+$/.test(image.image || '') &&
      image.digest === imageDigest &&
      JSON.stringify(image.platforms?.slice().sort()) ===
        JSON.stringify(['linux/amd64', 'linux/arm64']) &&
      image.native_artifacts_reused === true &&
      image.amd64_runtime_probe === true &&
      image.arm64_image_runtime_probe === true,
    'OCI receipt source/tag/digest/platform/probe mismatch'
  );
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-finalize-'));
  try {
    const inputs = [
      ...TARGETS.map((target) => nativeName(sha, target)),
      'chefgroep-commander-plugin-' + tag + '.tar.gz',
    ];
    for (const name of inputs) {
      fs.writeFileSync(path.join(temp, name), verifiedBytes(path.join(dist, name)), { flag: 'wx' });
      sidecar(path.join(temp, name));
    }
    // Re-derive, do not trust a role/docs manifest or a rehashed ZIP alone.
    const expected = buildReleaseCompanions({ root, dist: temp, tag, sha });
    const names = [...inputs, ...companionNames(tag, sha)].sort();
    ensure(
      JSON.stringify(
        fs
          .readdirSync(dist)
          .filter((n) => /\.(tar\.gz|zip)$/.test(n))
          .sort()
      ) === JSON.stringify(names),
      'incomplete or unknown archive in release'
    );
    for (const name of names)
      ensure(
        hash(verifiedBytes(path.join(dist, name))) === digest(path.join(temp, name)),
        'release derivative differs from verified source: ' + name
      );
    const indexPath = path.join(dist, 'release-index.json');
    absent(indexPath);
    absent(indexPath + '.sha256');
    const index = {
      schema_version: 1,
      product: 'chefgroep-commander',
      version,
      git_sha: sha,
      source_date_epoch: epoch,
      source_graph_fingerprint: expected.source_graph_fingerprint,
      channels: ['server', 'web', 'mcp', 'chatgpt-plugin', 'docs', 'oci-image'],
      targets: [...TARGETS],
      image: { reference: image.image + '@' + imageDigest, digest: imageDigest, source_sha: sha },
      assets: [...names, 'release-image.json'].sort().map((name) => ({
        name,
        sha256: digest(path.join(dist, name)),
        size_bytes: fs.lstatSync(path.join(dist, name)).size,
      })),
      note: 'Offline inventory only; not attestation verification, publication, deployment, OAuth consent or client attachment.',
    };
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n', { flag: 'wx' });
    sidecar(indexPath);
    return {
      index: path.basename(indexPath),
      version,
      git_sha: sha,
      targets: [...TARGETS],
      source_graph_fingerprint: expected.source_graph_fingerprint,
    };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = {};
    for (const value of process.argv.slice(2)) {
      const match = value.match(/^--(tag|sha|dist|mode|image-digest)=(.+)$/);
      ensure(match && !Object.hasOwn(args, match[1]), 'unknown or duplicate argument');
      args[match[1]] = match[2];
    }
    ensure(['prepare', 'finalize'].includes(args.mode), 'mode must be prepare or finalize');
    ensure(args.mode !== 'prepare' || !args['image-digest'], 'image-digest is finalize-only');
    const options = { ...args, imageDigest: args['image-digest'] };
    console.log(
      JSON.stringify(
        args.mode === 'prepare'
          ? buildReleaseCompanions(options)
          : finalizeReleaseCompanions(options)
      )
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
