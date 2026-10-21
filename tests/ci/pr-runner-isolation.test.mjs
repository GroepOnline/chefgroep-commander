import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readWorkflow(file) {
  return fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');
}

test('PR workflows never mount docker socket or request elevated host permissions', () => {
  const prWorkflows = ['ci.yml', 'codeql.yml', 'release-publication-probe.yml'];
  for (const file of prWorkflows) {
    const content = readWorkflow(file);
    // Docker daemon socket must never be mounted or bound
    assert.doesNotMatch(content, /(?:volumes:|-v).*docker\.sock/, `${file} must not mount docker.sock`);
    // Sudo execution is forbidden in disposable PR jobs
    assert.doesNotMatch(content, /sudo\s+/, `${file} must not run sudo`);
    // Publisher secrets / write tokens are forbidden in PR jobs
    assert.doesNotMatch(content, /commander-release-publisher/, `${file} must not route to release publisher`);
    assert.doesNotMatch(content, /COMMANDER_PUBLISHER/, `${file} must not reference publisher credentials`);
  }
});

test('release artifact workflow strictly separates build from trusted publish', () => {
  const content = readWorkflow('release-artifact.yml');
  const buildBlock = content.slice(content.indexOf('  build:'), content.indexOf('  publish:'));
  assert.doesNotMatch(buildBlock, /docker\.sock/);
  assert.doesNotMatch(buildBlock, /sudo\s+/);
  assert.doesNotMatch(buildBlock, /commander-release-publisher/);
  assert.doesNotMatch(buildBlock, /COMMANDER_PUBLISHER/);
});

test('OCI ARC admission smoke and probe enforce ephemeral runner isolation invariants', () => {
  const smoke = readWorkflow('oci-arc-admission-smoke.yml');
  assert.match(smoke, /test ! -e \/var\/run\/docker\.sock/);
  assert.match(smoke, /test ! -e \/etc\/chef/);
  assert.match(smoke, /test ! -e \/srv\/chef/);
  assert.match(smoke, /test ! -r \/var\/run\/secrets\/kubernetes\.io\/serviceaccount\/token/);
  assert.match(smoke, /SECURITY_FAILURE: forbidden private endpoint reachable/);
  assert.match(smoke, /SECURITY_FAILURE: private\/edge endpoint reachable/);

  const probe = readWorkflow('release-publication-probe.yml');
  assert.match(probe, /test ! -e \/var\/run\/docker\.sock/);
});

test('Actionlint configuration disallows retired runner labels', () => {
  const actionlint = fs.readFileSync(path.join(ROOT, '.github/actionlint.yaml'), 'utf8');
  assert.doesNotMatch(actionlint, /heavy/);
  assert.doesNotMatch(actionlint, /pr-isolated/);
  assert.doesNotMatch(actionlint, /artifact-pr/);
  assert.match(actionlint, /commander-ci-oci/);
  assert.match(actionlint, /chefgroep-ci-oci/);
  assert.match(actionlint, /commander-publisher-rootless/);
});

test('CI runner documentation accurately records decommissioned hosts and legacy boundaries', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'deploy/ci-runners/README.md'), 'utf8');
  assert.match(readme, /weg54/);
  assert.match(readme, /bc-scan-2/);
  assert.match(readme, /tailscale-gitops/);
  assert.match(readme, /commander-ci-ephemeral/);
  assert.match(readme, /commander-ci-oci/);
  assert.match(readme, /chefgroep-ci-ephemeral/);
  assert.match(readme, /chefgroep-ci-oci/);
  assert.match(readme, /scripts\/ci\/dispatch-oci-fallback\.sh/);
});
