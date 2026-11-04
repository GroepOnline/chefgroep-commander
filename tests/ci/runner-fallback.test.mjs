import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const codeql = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
const script = fs.readFileSync(path.join(ROOT, 'scripts/ci/dispatch-oci-fallback.sh'), 'utf8');
const readme = fs.readFileSync(path.join(ROOT, 'deploy/ci-runners/README.md'), 'utf8');

test('CI and CodeQL expose an explicit shared OCI fallback selected by variable or dispatch', () => {
  for (const [name, source] of [
    ['ci.yml', ci],
    ['codeql.yml', codeql],
  ]) {
    assert.match(source, /^  workflow_dispatch:\n    inputs:\n      runner_group:/m, name);
    assert.match(source, /^        default: commander-ci-ephemeral\s*$/m, name);
    assert.match(source, /^          - chefgroep-ci-ephemeral\s*$/m, name);

    const runsOn = (source.match(/^    runs-on:\s*$/gm) || []).length;
    const selectors = (
      source.match(
        /^      group: \$\{\{ github\.event\.inputs\.runner_group \|\| vars\.COMMANDER_CI_RUNNER_GROUP \|\| 'commander-ci-ephemeral' \}\}$/gm
      ) || []
    ).length;
    assert.equal(selectors, runsOn, `${name}: every job must use the fallback-aware selector`);
    assert.match(source, /vars\.COMMANDER_CI_RUNNER_GROUP/, name);
    assert.match(
      source,
      /^      labels: \$\{\{ \(github\.event\.inputs\.runner_group \|\| vars\.COMMANDER_CI_RUNNER_GROUP\) == 'chefgroep-ci-ephemeral' && 'chefgroep-ci-oci' \|\| 'commander-ci-oci' \}\}$/m,
      name
    );
    assert.doesNotMatch(source, /\b(ubuntu|windows|macos)-(latest|\d)/, name);
  }
});

test('fallback dispatch uses the admitted shared OCI group for both required workflows', () => {
  assert.match(script, /workflows=\(ci\.yml codeql\.yml\)/);
  assert.match(script, /gh workflow run "\$workflow"/);
  assert.match(script, /runner_group="chefgroep-ci-ephemeral"/);
  assert.doesNotMatch(script, /\bsudo\s+/);
  assert.match(readme, /chefgroep-ci-ephemeral/);
  assert.match(readme, /chefgroep-ci-oci/);
  assert.match(readme, /scripts\/ci\/dispatch-oci-fallback\.sh/);
});

test('fallback dispatch pins one resolved commit and refuses split-head evidence', () => {
  assert.match(
    script,
    /gh api "repos\/\$\{repo\}\/commits\/\$\{ref\}"/,
    'branch ref is resolved to an immutable SHA before any dispatch'
  );
  assert.match(script, /workflow_dispatch/, 'each workflow is preflighted for the trigger');
  assert.match(script, /ref=\$\{sha\}/, 'preflight reads the workflow at the pinned commit');
  assert.match(script, /headSha/, 'dispatched runs are verified against the resolved SHA');
  assert.match(script, /row\.headSha === want/, 'only a run pinned to this dispatch verifies');
  assert.match(script, /became visible at %s/, 'an invisible or foreign-only dispatch fails closed');
});

test('fallback CI and CodeQL runs on one ref never cancel each other across event types', () => {
  assert.match(ci, /group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}-\$\{\{ github\.event_name \}\}/);
  assert.match(codeql, /group: codeql-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}-\$\{\{ github\.event_name \}\}/);
});
