import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Minimal artifacts that satisfy the install-artifact.sh contract for tests
// that exercise install/cutover/reuse semantics rather than packaging. The
// real git-archive + npm-ci + gzip pipeline is covered separately by the
// builder and determinism tests; duplicating it per installer test only
// re-verified the same tree layout at a large wall-clock cost.
export const COMMANDERD_STUB = '#!/bin/sh\necho "usage: commanderd <command>" >&2\nexit 2\n';

// Default COMMANDER_SERVICE_SCOPE_FIXTURE for tests that spawn deploy scripts
// under COMMANDER_TEST_ISOLATED=1: an idle host with no commander unit. The
// isolated scope probe refuses to fabricate facts, so spawn helpers inject
// this once; tests exercising a specific scope override it via their own env.
export const ALL_INACTIVE_SERVICE_SCOPE_FIXTURE = JSON.stringify({
  systemFragment: '',
  systemActive: 'inactive',
  systemEnabled: 'disabled',
  userActive: 'inactive',
  userEnabled: 'disabled',
});

// Files the installer consumes from the release tree (unit install, runtime
// env, and the mode-sensitive executable/service pair used by reuse checks).
const DEPLOY_FILES = [
  'chefgroep-commander.service',
  'chefgroep-commander-update-check.service',
  'chefgroep-commander-update-check.timer',
  'update.sh',
  'check-update.mjs',
  'doctor.sh',
  'ensure-runtime-env.mjs',
];

const digest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export function writeInstallerArtifact({
  root,
  sha,
  dir,
  nativeTarget = null,
  binaryBody = COMMANDERD_STUB,
  manifest = {},
}) {
  const stage = path.join(dir, '.artifact-stage');
  fs.mkdirSync(path.join(stage, 'deploy', 'linux'), { recursive: true });
  const members = ['release-manifest.json'];
  for (const name of DEPLOY_FILES) {
    const source = path.join(root, 'deploy', 'linux', name);
    const dest = path.join(stage, 'deploy', 'linux', name);
    fs.copyFileSync(source, dest);
    fs.chmodSync(dest, fs.statSync(source).mode & 0o777);
    members.push(`deploy/linux/${name}`);
  }
  let manifestDoc;
  if (nativeTarget) {
    const binary = path.join(stage, 'bin', 'commanderd');
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, binaryBody, { mode: 0o755 });
    manifestDoc = {
      schema_version: 2,
      product: 'chefgroep-commander',
      git_sha: sha,
      artifact_format: 'runtime-native-tar-gzip-v2',
      native_target: nativeTarget,
      commanderd_path: 'bin/commanderd',
      commanderd_sha256: digest(binary),
      linux_glibc_required: '2.17',
      native_build_backend: 'container',
      native_build_image: `rust:test@sha256:${'a'.repeat(64)}`,
      ...manifest,
    };
    members.unshift('bin/commanderd');
  } else {
    manifestDoc = { schema_version: 1, product: 'chefgroep-commander', git_sha: sha, ...manifest };
  }
  fs.writeFileSync(path.join(stage, 'release-manifest.json'), `${JSON.stringify(manifestDoc, null, 2)}\n`);
  fs.writeFileSync(
    path.join(stage, 'SHA256SUMS'),
    members.map((name) => `${digest(path.join(stage, name))}  ${name}\n`).join('')
  );
  const name = nativeTarget
    ? `chefgroep-commander-${sha.slice(0, 12)}-${nativeTarget}.tar.gz`
    : `chefgroep-commander-${sha.slice(0, 12)}.tar.gz`;
  const artifact = path.join(dir, name);
  const packed = spawnSync('tar', ['-czf', artifact, '-C', stage, '.'], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  fs.rmSync(stage, { recursive: true, force: true });
  const hash = digest(artifact);
  fs.writeFileSync(`${artifact}.sha256`, `${hash}  ${name}\n`);
  return { artifact, hash };
}
