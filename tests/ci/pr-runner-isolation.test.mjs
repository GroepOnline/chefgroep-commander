import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readWorkflow(file) {
  return fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');
}

function hasDockerSocketMount(content) {
  // Catch single-line CLI bind flags (-v, --volume, --mount) and multi-line YAML volumes lists.
  if (/(?:^|[\s"'=])(?:-v|--volume|--mount)\b[^\n]*docker\.sock/.test(content)) {
    return true;
  }
  if (/^([ \t]*)volumes:[ \t]*(?:#[^\n]*)?(?:\n\1[ \t]+[^\n]*)*docker\.sock/m.test(content)) {
    return true;
  }
  const parsed = parse(content);
  const stack = [parsed];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.volumes)) {
      if (node.volumes.some((entry) => (JSON.stringify(entry) ?? '').includes('docker.sock'))) {
        return true;
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return false;
}

test('hasDockerSocketMount catches multi-line YAML volumes lists, object-form entries, and CLI flags without false positives', () => {
  assert.equal(
    hasDockerSocketMount(
      'jobs:\n  build:\n    container:\n      image: node:22\n      volumes:\n        - /var/run/docker.sock:/var/run/docker.sock\n'
    ),
    true
  );
  assert.equal(
    hasDockerSocketMount(
      'jobs:\n  build:\n    container:\n      image: node:22\n      volumes: [{ source: /var/run/docker.sock, target: /var/run/docker.sock }]\n'
    ),
    true
  );
  assert.equal(
    hasDockerSocketMount(
      'jobs:\n  build:\n    container:\n      image: node:22\n      volumes:\n        - type: bind\n          source: /var/run/docker.sock\n          target: /var/run/docker.sock\n'
    ),
    true
  );
  assert.equal(
    hasDockerSocketMount(
      'jobs:\n  build:\n    container:\n      image: node:22\n      volumes: [{ source: /tmp/cache, target: /cache }]\n'
    ),
    false
  );
  assert.equal(
    hasDockerSocketMount(
      'jobs:\n  build:\n    steps:\n      - run: docker run -v /var/run/docker.sock:/var/run/docker.sock alpine\n'
    ),
    true
  );
  assert.equal(
    hasDockerSocketMount(
      'jobs:\n  build:\n    steps:\n      - run: test ! -e /var/run/docker.sock\n'
    ),
    false
  );
});

test('PR workflows never mount docker socket or request elevated host permissions', () => {
  const prWorkflows = [
    'ci.yml',
    'codeql.yml',
    'release-publication-probe.yml',
    'verify-githooks-kit.yml',
  ];
  for (const file of prWorkflows) {
    const content = readWorkflow(file);
    // Docker daemon socket must never be mounted or bound
    assert.equal(hasDockerSocketMount(content), false, `${file} must not mount docker.sock`);
    // Sudo execution is forbidden in disposable PR jobs
    assert.doesNotMatch(content, /sudo\s+/, `${file} must not run sudo`);
    // Publisher secrets / write tokens are forbidden in PR jobs
    assert.doesNotMatch(
      content,
      /commander-release-publisher/,
      `${file} must not route to release publisher`
    );
    assert.doesNotMatch(
      content,
      /COMMANDER_PUBLISHER/,
      `${file} must not reference publisher credentials`
    );
  }
  const verifyKit = parse(readWorkflow('verify-githooks-kit.yml'));
  assert.deepEqual(verifyKit.jobs['verify-githooks-kit']['runs-on'], {
    group:
      "${{ github.event.inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP || 'commander-ci-ephemeral' }}",
    labels:
      "${{ (github.event.inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP) == 'chefgroep-ci-ephemeral' && 'chefgroep-ci-oci' || 'commander-ci-oci' }}",
  });
});

test('release artifact workflow strictly separates build from trusted publish', () => {
  const content = readWorkflow('release-artifact.yml');
  const buildBlock = content.slice(content.indexOf('  build:'), content.indexOf('  publish:'));
  assert.doesNotMatch(buildBlock, /docker\.sock/);
  assert.doesNotMatch(buildBlock, /sudo\s+/);
  assert.doesNotMatch(buildBlock, /commander-release-publisher/);
  assert.doesNotMatch(buildBlock, /COMMANDER_PUBLISHER/);
});

test('publication probe admits only ready same-repository PRs at their exact head', () => {
  const content = readWorkflow('release-publication-probe.yml');
  const unit = content.slice(content.indexOf('  unit:'), content.indexOf('  publication:'));
  const condition = unit.match(/^    if: (.+)$/m)?.[1];
  assert.ok(condition, 'the standalone OCI unit lane must have an admission condition');
  for (const eventName of ['pull_request', 'workflow_dispatch', 'schedule']) {
    for (const sameRepository of [true, false]) {
      for (const draft of [true, false]) {
        const github = {
          event_name: eventName,
          repository: 'GroepOnline/chefgroep-commander',
          event: {
            pull_request: {
              draft,
              head: {
                repo: {
                  full_name: sameRepository ? 'GroepOnline/chefgroep-commander' : 'untrusted/fork',
                },
              },
            },
          },
        };
        const admitted = runInNewContext(`(${condition})`, { github }, { timeout: 100 });
        assert.equal(
          admitted,
          eventName === 'pull_request' && sameRepository && !draft,
          `${eventName}, sameRepository=${sameRepository}, draft=${draft}`
        );
      }
    }
  }
  assert.match(unit, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(unit, /persist-credentials: false/);
});

test('publication probe runs when a same-repository draft becomes ready without a new commit', () => {
  const workflow = parse(readWorkflow('release-publication-probe.yml'));
  const activityTypes = workflow.on.pull_request.types ?? ['opened', 'synchronize', 'reopened'];
  const github = {
    event_name: 'pull_request',
    repository: 'GroepOnline/chefgroep-commander',
    event: {
      action: 'opened',
      pull_request: {
        draft: true,
        head: { repo: { full_name: 'GroepOnline/chefgroep-commander' } },
      },
    },
  };
  const runsUnit = () =>
    activityTypes.includes(github.event.action) &&
    runInNewContext(`(${workflow.jobs.unit.if})`, { github }, { timeout: 100 });

  assert.equal(runsUnit(), false, 'opening a draft must not schedule the OCI unit job');
  github.event.action = 'ready_for_review';
  github.event.pull_request.draft = false;
  assert.equal(
    runsUnit(),
    true,
    'marking the unchanged draft ready must schedule the OCI unit job'
  );
});

test(
  'publication unit checks need only Node while live publication retains pinned CLI checks',
  {
    skip: process.platform !== 'linux',
  },
  () => {
    const workflow = parse(readWorkflow('release-publication-probe.yml'));
    const unit = workflow.jobs.unit.steps;
    const publication = workflow.jobs.publication.steps;
    assert.equal(
      unit.some((step) => /install-ci-tool\.sh/.test(step.run ?? '')),
      false
    );
    const guard = unit.find((step) => /RUNNER_OS/.test(step.run ?? ''));
    assert.ok(guard);
    assert.match(guard.run, /test "\$RUNNER_OS" = Linux/);
    assert.match(guard.run, /test "\$RUNNER_ARCH" = X64/);
    assert.match(guard.run, /test ! -e \/var\/run\/docker\.sock/);
    assert.ok(publication.some((step) => step.run === 'bash scripts/ci/install-ci-tool.sh gh'));
    assert.ok(
      publication.some((step) => /for tool in gh docker git tar curl/.test(step.run ?? ''))
    );
    const checks = unit.find((step) =>
      /node --test tests\/release\/publication-probe\.test\.mjs/.test(step.run ?? '')
    );
    assert.ok(checks);
    const bin = fs.mkdtempSync(path.join(tmpdir(), 'commander-node-only-'));
    try {
      fs.symlinkSync(process.execPath, path.join(bin, 'node'));
      const env = { ...process.env, PATH: bin };
      // The child is a separate test runner, not a recursive test-file import.
      delete env.NODE_TEST_CONTEXT;
      const output = execFileSync('/bin/bash', ['-euc', checks.run], {
        cwd: ROOT,
        env,
        encoding: 'utf8',
        timeout: 15000,
      });
      const tests = Number(output.match(/(?:#|ℹ) tests (\d+)\b/)?.[1]);
      const passed = Number(output.match(/(?:#|ℹ) pass (\d+)\b/)?.[1]);
      assert.ok(tests > 0, 'the isolated runner must execute the standalone tests');
      assert.equal(passed, tests);
      assert.match(output, /(?:#|ℹ) fail 0\b/);
    } finally {
      fs.rmSync(bin, { recursive: true, force: true });
    }
  }
);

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
