#!/usr/bin/env node
// Exact-SHA Commander Web/MCP releases derived from signed native artifacts.
// No network access, new dependency resolution, credential handling or deployment.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TARGETS = Object.freeze([
  'x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu',
]);
const ROLES = Object.freeze(['web', 'mcp']);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function ensure(condition, reason) {
  if (!condition) throw new Error(reason);
}
function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function digest(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function run(exe, args, options = {}) {
  const result = spawnSync(exe, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) {
    throw new Error(exe + ' failed: ' + (result.error?.message || result.stderr || result.status).toString().slice(0, 1400));
  }
  return result.stdout || '';
}
function absent(file) { ensure(!fs.existsSync(file), 'refusing overwrite: ' + path.basename(file)); }
function verifySidecar(file) {
  ensure(fs.statSync(file).isFile(), 'missing required asset: ' + file);
  const expected = digest(file) + '  ' + path.basename(file);
  ensure(fs.readFileSync(file + '.sha256', 'utf8').trim() === expected,
    'incorrect SHA256 sidecar: ' + path.basename(file));
}
function sidecar(file) {
  fs.writeFileSync(file + '.sha256', digest(file) + '  ' + path.basename(file) + '\n', { flag: 'wx' });
}
function tarStage(stage, output, epoch) {
  absent(output);
  ensure(Number.isSafeInteger(epoch) && epoch > 0, 'release source epoch missing');
  run('bash', ['-o', 'pipefail', '-c',
    'tar --sort=name --mtime="@$3" --owner=0 --group=0 --numeric-owner -C "$1" -cf - . | gzip -n > "$2"',
    'bash', stage, output, String(epoch)]);
  sidecar(output);
}
function checksums(stage) {
  run('bash', ['-o', 'pipefail', '-c',
    'find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS'],
  { cwd: stage });
}
function unpack(archive, destination) { run('tar', ['-xzf', archive, '-C', destination]); }
function files(stage, relative = '') {
  return fs.readdirSync(path.join(stage, relative), { withFileTypes: true })
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    .flatMap((item) => {
      const name = path.posix.join(relative, item.name);
      ensure(!item.isSymbolicLink(), 'ZIP cannot ship a symlink: ' + name);
      ensure(item.isDirectory() || item.isFile(), 'ZIP cannot ship special file: ' + name);
      return item.isDirectory() ? files(stage, name) : [name];
    });
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function writePluginZip(stage, output, epoch) {
  absent(output);
  const date = new Date(epoch * 1000);
  const year = date.getUTCFullYear();
  ensure(year >= 1980 && year <= 2107, 'ZIP time not representable');
  const dateBits = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const timeBits = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  const localBlocks = [], centralBlocks = [];
  let offset = 0;
  const names = files(stage);
  ensure(names.length > 0 && names.length < 65536, 'ZIP entry count invalid');
  for (const name of names) {
    const filename = Buffer.from(name);
    const data = fs.readFileSync(path.join(stage, name));
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(timeBits, 10);
    local.writeUInt16LE(dateBits, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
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
  const centralLength = centralBlocks.reduce((n, part) => n + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(centralLength, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(output, Buffer.concat([...localBlocks, ...centralBlocks, end]), { flag: 'wx' });
  sidecar(output);
}
function componentArchive(nativeDir, dist, manifest, nativeName, role) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-component-'));
  try {
    const staged = path.join(temp, 'component');
    fs.cpSync(nativeDir, staged, { recursive: true, force: false, errorOnExist: true });
    const executable = 'bin/commander-' + role;
    const launcher = '#!/bin/sh\nset -eu\n' +
      'ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\n' +
      'export COMMANDER_CONNECT_UI=' + (role === 'web' ? '1' : '0') + '\n' +
      (role === 'mcp' ? 'export COMMANDER_APP_UI=0\n' : '') +
      'exec node "$ROOT/packages/gateway/src/cli.mjs" "$@"\n';
    fs.writeFileSync(path.join(staged, executable), launcher, { flag: 'wx', mode: 0o755 });
    fs.writeFileSync(path.join(staged, 'component-manifest.json'), JSON.stringify({
      schema_version: 1, product: 'chefgroep-commander', role,
      version: manifest.version, git_sha: manifest.git_sha,
      native_target: manifest.native_target, native_release_artifact: nativeName,
      entrypoint: executable, deployment_state: 'NOT_DEPLOYED',
    }, null, 2) + '\n', { flag: 'wx' });
    const summary = role === 'web'
      ? 'Operator Web is the existing authenticated Commander gateway UI, not a new independent frontend server.'
      : 'Streamable HTTP MCP is the existing Commander gateway with its Bearer/OAuth policy.';
    fs.writeFileSync(path.join(staged, 'COMPONENT-README.md'),
      '# Commander ' + role.toUpperCase() + ' release\n\n' + summary + '\n\n' +
      'Run `' + executable + '` after configuring explicit device identity, allowed directories, an authenticated ingress and a private port.\n' +
      'The gateway binds to loopback by default. Web and MCP roles share the same runtime and MUST NOT bind the same port.\n' +
      'No credential is packaged. Publishing is not device routing, OAuth consent, or client installation.\n',
      { flag: 'wx' });
    checksums(staged);
    const name = 'chefgroep-commander-' + role + '-' + manifest.git_sha.slice(0, 12) +
      '-' + manifest.native_target + '.tar.gz';
    tarStage(staged, path.join(dist, name), manifest.source_date_epoch);
    return name;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function buildReleaseCompanions({ root = ROOT, dist, tag, sha } = {}) {
  ensure(/^v\d+\.\d+\.\d+$/.test(tag || ''), 'versioned release tag required');
  ensure(/^[0-9a-f]{40}$/.test(sha || ''), 'exact full source SHA required');
  ensure(typeof dist === 'string' && fs.statSync(dist).isDirectory(), 'dist directory required');
  const version = tag.slice(1);
  const all = [];
  const roles = [];
  let epoch = null;
  for (const target of TARGETS) {
    const nativeName = 'chefgroep-commander-' + sha.slice(0, 12) + '-' + target + '.tar.gz';
    verifySidecar(path.join(dist, nativeName));
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-source-'));
    try {
      unpack(path.join(dist, nativeName), temp);
      run('sha256sum', ['-c', 'SHA256SUMS'], { cwd: temp, stdio: ['ignore', 'ignore', 'pipe'] });
      const manifest = json(path.join(temp, 'release-manifest.json'));
      ensure(manifest.schema_version === 2 && manifest.artifact_format === 'runtime-native-tar-gzip-v2' &&
        manifest.version === version && manifest.git_sha === sha && manifest.native_target === target,
      'native release identity mismatch for ' + target);
      ensure(Number.isSafeInteger(manifest.source_date_epoch) && manifest.source_date_epoch > 0,
        'native source epoch missing');
      if (epoch === null) epoch = manifest.source_date_epoch;
      ensure(epoch === manifest.source_date_epoch, 'native target epoch drift');
      ensure(digest(path.join(temp, 'bin/commanderd')) === manifest.commanderd_sha256,
        'native binary checksum mismatch');
      for (const file of ['packages/gateway/src/cli.mjs', 'packages/operator-web/src/pages.mjs',
        'deploy/linux/install-artifact.sh']) {
        ensure(fs.statSync(path.join(temp, file)).isFile(), 'runtime missing ' + file);
      }
      all.push(nativeName);
      for (const role of ROLES) {
        const built = componentArchive(temp, dist, manifest, nativeName, role);
        all.push(built);
        roles.push(built);
      }
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  const checkedEpoch = Number(run('git', ['-C', root, 'show', '-s', '--format=%ct', sha]).trim());
  ensure(epoch === checkedEpoch, 'native source epoch differs from immutable Git source');
  const pluginName = 'chefgroep-commander-plugin-' + tag + '.tar.gz';
  verifySidecar(path.join(dist, pluginName));
  const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-plugin-'));
  try {
    unpack(path.join(dist, pluginName), pluginRoot);
    const plugin = json(path.join(pluginRoot, 'release-manifest.json'));
    ensure(plugin.git_sha === sha && plugin.version === version, 'plugin SHA/version differs from native runtime');
    for (const file of ['plugin.json', 'mcp.json', '.codex-plugin/plugin.json']) {
      ensure(fs.statSync(path.join(pluginRoot, file)).isFile(), 'plugin file missing: ' + file);
    }
    writePluginZip(pluginRoot, path.join(dist, 'chefgroep-commander-plugin-' + tag + '.zip'), epoch);
  } finally { fs.rmSync(pluginRoot, { recursive: true, force: true }); }
  const docsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-release-docs-'));
  let graphFingerprint;
  try {
    const archive = execFileSync('git', ['-C', root, 'archive', sha, '--',
      'docs', 'wiki', 'README.md', 'AGENTS.md'], { maxBuffer: 64 * 1024 * 1024 });
    run('tar', ['-xf', '-', '-C', docsDir], { input: archive });
    const graph = json(path.join(docsDir, 'docs/graph/agent-graph.json'));
    ensure(graph.schema === 'chefgroep.agent-graph/v1' &&
      /^[0-9a-f]{64}$/.test(graph.input_sha256 || ''), 'graph fingerprint missing or invalid');
    graphFingerprint = graph.input_sha256;
    for (const file of ['docs/graph/agent-graph.html', 'docs/graph/agent-graph.dot',
      'wiki/Code-Graph.md', 'wiki/Agent-Graph.md', 'docs/RELEASE.md']) {
      ensure(fs.statSync(path.join(docsDir, file)).isFile(), 'required documentation missing: ' + file);
    }
    ensure(fs.readFileSync(path.join(docsDir, 'wiki/Code-Graph.md'), 'utf8').includes(graphFingerprint),
      'release code graph does not match graph JSON fingerprint');
    fs.writeFileSync(path.join(docsDir, 'release-docs-manifest.json'), JSON.stringify({
      schema_version: 1, product: 'chefgroep-commander', version, git_sha: sha,
      source_date_epoch: epoch, graph_input_sha256: graphFingerprint,
      source_evidence_only: true,
    }, null, 2) + '\n', { flag: 'wx' });
    const docsName = 'chefgroep-commander-docs-' + tag + '.tar.gz';
    tarStage(docsDir, path.join(dist, docsName), epoch);
    all.push(docsName);
  } finally { fs.rmSync(docsDir, { recursive: true, force: true }); }
  all.push(pluginName);
  const existingTar = fs.readdirSync(dist).filter((name) => name.endsWith('.tar.gz')).sort();
  ensure(JSON.stringify(existingTar) === JSON.stringify(all.sort()),
    'release must contain exactly 2 native, 4 web/MCP, 1 plugin and 1 docs archives');
  return { prepared: true, version, git_sha: sha, targets: [...TARGETS],
    profiles: roles, source_graph_fingerprint: graphFingerprint };
}

export function finalizeReleaseCompanions({ dist, tag, sha } = {}) {
  ensure(/^v\d+\.\d+\.\d+$/.test(tag || ''), 'versioned release tag required');
  ensure(/^[0-9a-f]{40}$/.test(sha || ''), 'exact full source SHA required');
  ensure(typeof dist === 'string' && fs.statSync(dist).isDirectory(), 'dist directory required');
  const version = tag.slice(1);
  const names = [];
  let epoch = null;
  for (const target of TARGETS) {
    const native = 'chefgroep-commander-' + sha.slice(0, 12) + '-' + target + '.tar.gz';
    verifySidecar(path.join(dist, native));
    names.push(native);
    for (const role of ROLES) {
      const name = 'chefgroep-commander-' + role + '-' + sha.slice(0, 12) + '-' + target + '.tar.gz';
      verifySidecar(path.join(dist, name));
      const component = JSON.parse(run('tar', ['-xOf', path.join(dist, name), './component-manifest.json']));
      ensure(component.role === role && component.git_sha === sha && component.version === version &&
        component.native_target === target && component.native_release_artifact === native,
        'role package manifest drift: ' + name);
      names.push(name);
    }
  }
  const plugin = 'chefgroep-commander-plugin-' + tag + '.tar.gz';
  const zip = 'chefgroep-commander-plugin-' + tag + '.zip';
  const docs = 'chefgroep-commander-docs-' + tag + '.tar.gz';
  for (const name of [plugin, zip, docs]) verifySidecar(path.join(dist, name));
  const pluginManifest = JSON.parse(run('tar', ['-xOf', path.join(dist, plugin), './release-manifest.json']));
  ensure(pluginManifest.git_sha === sha && pluginManifest.version === version, 'plugin identity drift');
  const docManifest = JSON.parse(run('tar', ['-xOf', path.join(dist, docs), './release-docs-manifest.json']));
  ensure(docManifest.git_sha === sha && docManifest.version === version &&
    /^[0-9a-f]{64}$/.test(docManifest.graph_input_sha256 || ''), 'docs source/graph drift');
  epoch = docManifest.source_date_epoch;
  names.push(plugin, docs);
  ensure(JSON.stringify(fs.readdirSync(dist).filter(n => n.endsWith('.tar.gz')).sort()) ===
    JSON.stringify(names.sort()), 'incomplete or unknown tarball in release');
  const imagePath = path.join(dist, 'release-image.json');
  ensure(fs.statSync(imagePath).isFile(), 'OCI image receipt required');
  const image = json(imagePath);
  ensure(image && typeof image === 'object' && !Array.isArray(image), 'OCI image receipt invalid');
  const assets = [...names, zip, 'release-image.json'];
  const index = {
    schema_version: 1, product: 'chefgroep-commander', version, git_sha: sha,
    source_date_epoch: epoch, source_graph_fingerprint: docManifest.graph_input_sha256,
    channels: ['server', 'web', 'mcp', 'chatgpt-plugin', 'docs', 'oci-image'],
    targets: [...TARGETS],
    assets: assets.sort().map((name) => ({ name, sha256: digest(path.join(dist, name)),
      size_bytes: fs.statSync(path.join(dist, name)).size })),
    note: 'Publication does not prove deployment, OAuth consent, actual remote routes or ChatGPT client attachment.',
  };
  const indexPath = path.join(dist, 'release-index.json');
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n', { flag: 'wx' });
  sidecar(indexPath);
  return { index: path.basename(indexPath), version, git_sha: sha,
    targets: [...TARGETS], source_graph_fingerprint: docManifest.graph_input_sha256 };

}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = Object.fromEntries(process.argv.slice(2).map((value) => {
      const match = value.match(/^--(tag|sha|dist|mode)=(.+)$/);
      ensure(Boolean(match), 'usage: --mode=prepare|finalize --tag=vX.Y.Z --sha=FULL_SHA --dist=dist');
      return [match[1], match[2]];
    }));
    ensure(Object.keys(args).length === 4, 'mode, tag, sha and dist required');
    ensure(['prepare', 'finalize'].includes(args.mode), 'mode must be prepare or finalize');
    console.log(JSON.stringify(args.mode === 'prepare' ? buildReleaseCompanions(args) : finalizeReleaseCompanions(args))); 
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
