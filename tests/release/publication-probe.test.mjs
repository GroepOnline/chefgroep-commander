import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as probe from '../../.github/scripts/probe-release-publication.mjs';
import {
  ATTESTATION_OIDC_ISSUER,
  classifyManifest,
  validateIndex,
  validateAssets,
  sidecarHash,
  resultStatus,
} from '../../.github/scripts/probe-release-publication.mjs';

const tag = 'v0.3.0';
const targets = ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu'];
const assets = targets
  .flatMap((target) => {
    const name = 'chefgroep-commander-0.3.0-' + 'a'.repeat(40) + '-' + target + '.tar.gz';
    return [name, name + '.sha256', name + '.SHA256SUMS'].map((name) => ({ name }));
  })
  .concat([
    { name: 'chefgroep-commander-plugin-' + tag + '.tar.gz' },
    { name: 'chefgroep-commander-plugin-' + tag + '.tar.gz.sha256' },
    { name: 'release-image.json' },
  ]);

test('publication tag defaults to the current source version, with an optional semver override', () => {
  assert.equal(probe.selectReleaseTag('0.3.3'), 'v0.3.3');
  assert.equal(probe.selectReleaseTag('12.34.56', ''), 'v12.34.56');
  assert.equal(probe.selectReleaseTag('0.3.3', 'v0.3.2'), 'v0.3.2');
});

test('publication tag selection rejects malformed source versions and arbitrary override refs', () => {
  for (const version of [
    undefined,
    null,
    3,
    '',
    'v0.3.3',
    '01.3.3',
    '0.3',
    '0.3.3-rc.1',
    '0.3.3+build',
    '0.3.3\n',
  ]) {
    assert.throws(() => probe.selectReleaseTag(version), /invalid source version/);
    assert.throws(() => probe.selectReleaseTag(version, 'v0.3.2'), /invalid source version/);
  }
  for (const override of [
    null,
    3,
    'main',
    'refs/tags/v0.3.3',
    'v01.3.3',
    'v0.3.3-rc.1',
    'v0.3.3+build',
    'v0.3.3\n',
    ' v0.3.3',
    'v0.3.3;echo unsafe',
  ]) {
    assert.throws(() => probe.selectReleaseTag('0.3.3', override), /invalid release tag/);
  }
});

test('publication workflow leaves the default tag selection to the collector', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/release-publication-probe.yml', import.meta.url),
    'utf8'
  );
  assert.doesNotMatch(workflow, /^\s+RELEASE_TAG:/m);
  assert.match(workflow, /run: node \.github\/scripts\/probe-release-publication\.mjs/);
});

test('publication probe verifies the enterprise OIDC issuer', () => {
  assert.equal(ATTESTATION_OIDC_ISSUER, 'https://token.actions.githubusercontent.com/groepteam');
});

test('registry absence is never inferred from 404, auth or network errors', () => {
  assert.equal(classifyManifest({ status: 1, stderr: 'manifest unknown' }).status, 'missing');
  assert.equal(classifyManifest({ status: 1, stderr: 'no such manifest' }).status, 'missing');
  for (const text of ['unauthorized', '404 Not Found', 'timeout', '']) {
    assert.equal(classifyManifest({ status: 1, stderr: text }).status, 'untrusted');
  }
  assert.equal(classifyManifest({ status: 0, stdout: 'broken' }).status, 'mismatch');
  for (const stdout of ['null', '[]', '"manifest"', '{}', '{"schemaVersion":1}']) {
    assert.equal(classifyManifest({ status: 0, stdout }).status, 'mismatch');
  }
  assert.equal(classifyManifest({ status: 0, stdout: '{"schemaVersion":2}' }).status, 'present');
  assert.equal(classifyManifest({ status: null, stderr: 'manifest unknown' }).status, 'untrusted');
  assert.equal(
    classifyManifest({ status: 1, stderr: 'manifest unknown', error: Error('timeout') }).status,
    'untrusted'
  );
});
test('release asset coverage rejects missing and duplicate checksums', () => {
  assert.equal(validateAssets(assets, tag).native.length, 2);
  assert.equal(validateAssets(assets.slice(0, -1), tag), null);
  assert.equal(validateAssets([...assets, assets[0]], tag), null);
  assert.equal(validateAssets(assets, 'v0.3.0;rm -rf /'), null);
  assert.equal(validateAssets([...assets, { name: '../untrusted' }], tag), null);
});
test('sidecar accepts only the exact named artifact', () => {
  const hash = 'a'.repeat(64);
  assert.equal(sidecarHash(hash + '  native.tar.gz\n', 'native.tar.gz'), hash);
  assert.equal(sidecarHash(hash + '  other.tar.gz\n', 'native.tar.gz'), null);
  assert.equal(sidecarHash(hash + '  ../native.tar.gz\n', 'native.tar.gz'), null);
});
test('image index requires both unique Linux architectures', () => {
  const arch = (architecture, os = 'linux') => ({
    digest: 'sha256:' + (architecture === 'amd64' ? 'a' : 'b').repeat(64),
    platform: { architecture, os },
  });
  assert.equal(validateIndex({ manifests: [arch('amd64'), arch('arm64')] }), true);
  assert.equal(validateIndex({ manifests: [arch('amd64')] }), false);
  assert.equal(validateIndex({ manifests: [arch('amd64'), arch('amd64'), arch('arm64')] }), false);
  assert.equal(validateIndex({ manifests: [arch('amd64'), arch('arm64', 'windows')] }), false);
  assert.equal(validateIndex({ manifests: [arch('amd64'), arch('arm64'), arch('s390x')] }), false);
  assert.equal(
    validateIndex({ manifests: [arch('amd64'), { ...arch('arm64'), digest: 'broken' }] }),
    false
  );
  assert.equal(validateIndex({ manifests: 'corrupt' }), false);
});
test('no empty, missing, untrusted or mismatched evidence is green', () => {
  assert.equal(resultStatus([]), 'untrusted');
  assert.equal(resultStatus(['present', 'present']), 'ready');
  assert.equal(resultStatus(['present', 'missing']), 'missing');
  assert.equal(resultStatus(['missing', 'untrusted']), 'untrusted');
  assert.equal(resultStatus(['untrusted', 'mismatch']), 'mismatch');
});

test('nightly publication and PR unit jobs use isolated OCI ARC instead of paid hosted runners', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/release-publication-probe.yml', import.meta.url),
    'utf8'
  );
  const selector =
    '    runs-on:\n      group: commander-ci-ephemeral\n      labels: commander-ci-oci';
  assert.equal(workflow.split(selector).length - 1, 2);
  assert.doesNotMatch(workflow, /runs-on: ubuntu-(?:latest|24\.04)/);
  assert.match(workflow, /Verify unprivileged OCI unit runner/);
  assert.match(workflow, /Refuse privileged runner and missing publication CLI/);
});
