import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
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
  const workflow = readFileSync(new URL('../../.github/workflows/release-publication-probe.yml', import.meta.url), 'utf8');
  const selector = '    runs-on:\n      group: commander-ci-ephemeral\n      labels: commander-ci-oci';
  assert.equal(workflow.split(selector).length - 1, 2);
  assert.doesNotMatch(workflow, /runs-on: ubuntu-(?:latest|24\.04)/);
  assert.match(workflow, /Prove read-only publication CLI prerequisites on OCI ARC/);
  assert.match(workflow, /Refuse privileged runner and missing publication CLI/);
});
