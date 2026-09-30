#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const SEMVER_TAG = /^v(\d+\.\d+\.\d+)$/;

function compareSemver(left, right) {
  const a = String(left).match(SEMVER_TAG)?.[1].split('.').map(Number);
  const b = String(right).match(SEMVER_TAG)?.[1].split('.').map(Number);
  if (!a || !b) fail('cannot compare non-SemVer release tags');
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function verifyMonotonic(tag, releases) {
  if (!SEMVER_TAG.test(tag)) fail('tag is not v<semver>');
  const newerOrEqual = releases.filter((row) => row && row.isDraft !== true &&
    row.tagName !== tag && SEMVER_TAG.test(String(row.tagName || '')) &&
    compareSemver(row.tagName, tag) >= 0)
    .sort((a, b) => compareSemver(b.tagName, a.tagName));
  if (newerOrEqual.length) fail(`release ${tag} is not newer than published ${newerOrEqual[0].tagName}`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const flags = {};
  for (const arg of argv) {
    const match = arg.match(/^--([a-z0-9-]+)=(.*)$/s);
    if (!match) {
      fail(`unknown argument: ${arg}`);
    }
    flags[match[1]] = match[2];
  }
  return flags;
}

function parseReleases(raw) {
  if (!raw) {
    fail('missing --releases-json');
  }
  const text = raw.startsWith('[') || raw.startsWith('{') ? raw : fs.readFileSync(raw, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('malformed --releases-json');
  }
  if (!Array.isArray(parsed)) {
    fail('releases JSON must be an array');
  }
  return parsed;
}

function printRollback(tag, releases) {
  if (!SEMVER_TAG.test(tag)) {
    fail('tag is not v<semver>');
  }
  const prior = releases
    .filter((row) => row && row.isDraft !== true && row.tagName !== tag &&
      SEMVER_TAG.test(String(row.tagName || '')) && compareSemver(row.tagName, tag) < 0)
    .sort((a, b) => compareSemver(b.tagName, a.tagName));
  process.stdout.write(`${prior[0]?.tagName || 'none'}\n`);
}

function readManifest(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail(`malformed manifest: ${file}`);
  }
  if (typeof parsed.version !== 'string' || !parsed.version.trim()) {
    fail('manifest missing version');
  }
  if (typeof parsed.git_sha !== 'string' || !/^[0-9a-f]{40}$/.test(parsed.git_sha)) {
    fail('manifest missing git_sha');
  }
  return parsed;
}

function verifyDigest(artifact, sidecar) {
  const line = fs.readFileSync(sidecar, 'utf8').trim();
  const match = line.match(/^([0-9a-f]{64})  (.+)$/);
  if (!match) {
    fail('malformed sha256 sidecar');
  }
  const expected = match[1];
  const named = match[2];
  if (path.basename(artifact) !== named) {
    fail(`sha256 sidecar names ${named}, artifact is ${path.basename(artifact)}`);
  }
  const actual = createHash('sha256').update(fs.readFileSync(artifact)).digest('hex');
  if (actual !== expected) {
    fail(`sha256 mismatch: sidecar=${expected} artifact=${actual}`);
  }
}

function verifyAncestor(commit, mainRef, gitDir) {
  if (commit === mainRef) {
    return;
  }
  const args = ['merge-base', '--is-ancestor', commit, mainRef];
  const result = spawnSync('git', gitDir ? ['-C', gitDir, ...args] : args, { encoding: 'utf8' });
  if (result.status !== 0) {
    fail(`commit ${commit} is not an ancestor of main (${mainRef})`);
  }
}

const argv = process.argv.slice(2);
const printRollbackMode = argv.includes('--print-rollback');
const verifyMonotonicMode = argv.includes('--verify-monotonic');
const flags = parseArgs(argv.filter((a) => a !== '--print-rollback' && a !== '--verify-monotonic'));

if (verifyMonotonicMode) {
  verifyMonotonic(flags.tag || '', parseReleases(flags['releases-json']));
  process.exit(0);
}

if (printRollbackMode) {
  printRollback(flags.tag || '', parseReleases(flags['releases-json']));
  process.exit(0);
}

const tag = flags.tag || '';
const tagMatch = tag.match(SEMVER_TAG);
if (!tagMatch) {
  fail('tag is not v<semver>');
}
const commit = (flags.commit || '').toLowerCase();
if (!/^[0-9a-f]{40}$/.test(commit)) {
  fail('commit must be a 40-char git sha');
}
const mainRef = flags['main-ref'] || '';
if (!mainRef) {
  fail('missing --main-ref');
}
const manifest = readManifest(flags.manifest || '');
if (flags['native-target'] && (
  manifest.schema_version !== 2 || manifest.product !== 'chefgroep-commander' ||
  manifest.artifact_format !== 'runtime-native-tar-gzip-v2' ||
  manifest.native_target !== flags['native-target']
)) fail(`manifest is not the expected native artifact for ${flags['native-target']}`);
if (tagMatch[1] !== manifest.version) {
  fail(`tag version ${tagMatch[1]} does not match manifest version ${manifest.version}`);
}
if (manifest.git_sha !== commit) {
  fail(`manifest git_sha ${manifest.git_sha} does not match commit ${commit}`);
}
verifyAncestor(commit, mainRef, flags['git-dir']);
verifyDigest(flags.artifact, flags['sha256-file']);
