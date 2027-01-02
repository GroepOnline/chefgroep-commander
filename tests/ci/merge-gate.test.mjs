import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const artifactWorkflow = fs.readFileSync(
  path.join(ROOT, '.github/workflows/release-artifact.yml'),
  'utf8'
);

function topLevelJobIds(source) {
  const jobs = source.match(/^jobs:\n([\s\S]*)$/m)?.[1] ?? '';
  return [...jobs.matchAll(/^  ([a-z0-9][a-z0-9-]*):\s*$/gm)].map((match) => match[1]);
}

function jobBlock(source, id) {
  const jobs = source.slice(source.indexOf('jobs:'));
  const start = jobs.search(new RegExp(`^  ${id}:\\s*$`, 'm'));
  if (start < 0) return '';
  const bodyStart = jobs.indexOf('\n', start) + 1;
  const remainder = jobs.slice(bodyStart);
  const nextJob = remainder.search(/^  [a-z0-9][a-z0-9-]*:\s*$/m);
  return jobs.slice(start, nextJob < 0 ? jobs.length : bodyStart + nextJob);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stepBlock(job, name) {
  const start = job.search(new RegExp(`^      - name: ${escapeRegExp(name)}\\s*$`, 'm'));
  if (start < 0) return '';
  const bodyStart = job.indexOf('\n', start) + 1;
  const remainder = job.slice(bodyStart);
  const nextStep = remainder.search(/^      - name: /m);
  return job.slice(start, nextStep < 0 ? job.length : bodyStart + nextStep);
}

function prStateScript(jobId = 'merge-gate') {
  const job = jobBlock(workflow, jobId);
  const resolve = stepBlock(job, 'Resolve live PR state');
  const script = resolve.match(/          script: \|\n([\s\S]*)/)?.[1] ?? '';
  return script
    .split('\n')
    .map((line) => line.replace(/^ {12}/, ''))
    .join('\n');
}

async function runPrStateScript({ state, liveHead, triggeredHead, jobId = 'merge-gate' }) {
  const outputs = {};
  const warnings = [];
  const core = {
    setOutput(name, value) {
      outputs[name] = value;
    },
    warning(message) {
      warnings.push(message);
    },
  };
  const github = {
    rest: {
      pulls: {
        async get() {
          return { data: { state, head: { sha: liveHead } } };
        },
      },
    },
  };
  const context = {
    payload: { pull_request: { number: 611, head: { sha: triggeredHead } } },
    repo: { owner: 'GroepOnline', repo: 'chefgroep-commander' },
  };
  const AsyncFunction = Object.getPrototypeOf(async function asyncNoop() {
    // Intentionally empty prototype probe.
  }).constructor;
  await new AsyncFunction('github', 'core', 'context', prStateScript(jobId))(github, core, context);
  return { outputs, warnings };
}

function assertOciFallbackSelector(block, label) {
  assert.match(
    block,
    /^    runs-on:\n      group: \$\{\{ github\.event\.inputs\.runner_group \|\| vars\.COMMANDER_CI_RUNNER_GROUP \|\| 'commander-ci-ephemeral' \}\}\n      labels: \$\{\{ \(github\.event\.inputs\.runner_group \|\| vars\.COMMANDER_CI_RUNNER_GROUP\) == 'chefgroep-ci-ephemeral' && 'chefgroep-ci-oci' \|\| 'commander-ci-oci' \}\}\s*$/m,
    label
  );
}

test('CI exposes independent quality, Node and native gates behind one merge-gate', () => {
  // The admission policy job runs first and decides the lane; every heavy
  // gate depends on it so a rejected or oversized PR never burns a runner.
  assert.deepEqual(topLevelJobIds(workflow), [
    'pr-policy',
    'quality',
    'githooks-kit',
    'staged-gates',
    'node-tests',
    'node-compat',
    'native',
    'security',
    'artifact-smoke',
    'workflow-lint',
    'merge-gate',
  ]);

  const policy = jobBlock(workflow, 'pr-policy');
  assert.match(policy, /^    permissions:\n      contents: read\n      pull-requests: read\s*$/m);
  assert.match(policy, /^    outputs:\n      lane: \$\{\{ steps\.scope\.outputs\.lane \}\}\s*$/m);
  // The gate must run the base-branch policy, not the PR head's copy —
  // otherwise a PR could rewrite its own admission classifier (self-certifying).
  assert.match(
    policy,
    /POLICY_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.sha \}\}/
  );

  assert.deepEqual(parseYaml(workflow).on.pull_request.types, [
    'opened',
    'synchronize',
    'reopened',
    'ready_for_review',
    'converted_to_draft',
  ]);

  const gate = jobBlock(workflow, 'merge-gate');
  assert.match(gate, /^    name: merge-gate\s*$/m);
  assert.match(gate, /^    if: always\(\) && !cancelled\(\)\s*$/m);
  assert.deepEqual(parseYaml(workflow).jobs['merge-gate'].needs, [
    'pr-policy',
    'quality',
    'githooks-kit',
    'staged-gates',
    'node-tests',
    'node-compat',
    'native',
    'security',
    'artifact-smoke',
    'workflow-lint',
  ]);
  for (const name of [
    'POLICY_RESULT',
    'POLICY_LANE',
    'QUALITY_RESULT',
    'GITHOOKS_KIT_RESULT',
    'STAGED_GATES_RESULT',
    'NODE_RESULT',
    'NODE_COMPAT_RESULT',
    'NATIVE_RESULT',
    'SECURITY_RESULT',
    'ARTIFACT_RESULT',
    'WORKFLOW_LINT_RESULT',
  ]) {
    assert.match(gate, new RegExp(`${name}:`));
  }

  const githooksKitWorkflow = fs.readFileSync(
    path.join(ROOT, '.github/workflows/verify-githooks-kit.yml'),
    'utf8'
  );
  assertOciFallbackSelector(
    jobBlock(githooksKitWorkflow, 'verify-githooks-kit'),
    'verify-githooks-kit'
  );
  assert.doesNotMatch(githooksKitWorkflow, /ubuntu-latest/);
});

test('pr-policy timeout covers measured cold-runner admission work', () => {
  const parsed = parseYaml(workflow);
  assert.ok(
    parsed.jobs['pr-policy']['timeout-minutes'] >= 5,
    'cold OCI admission must not cancel after its measured three-minute floor'
  );
});

test('node-tests keeps a finite timeout above its sharded measured floor', () => {
  const parsed = parseYaml(workflow);
  assert.ok(
    parsed.jobs['node-tests']['timeout-minutes'] >= 40,
    'sharded node-tests must retain a finite hang bound with cleanup and reporting headroom'
  );
});

test('node-compat timeout covers the measured shared-runner floor', () => {
  const parsed = parseYaml(workflow);
  assert.ok(
    parsed.jobs['node-compat']['timeout-minutes'] >= 40,
    'node-compat must not cancel at 20m while the shared-runner suite is still progressing'
  );
});

test('node-tests uses three exact built-in shards with unique timing artifacts', () => {
  const node = jobBlock(workflow, 'node-tests');
  const matrix = node
    .match(/matrix:\n\s+shard: \[([^\]]+)\]/)?.[1]
    .split(',')
    .map((value) => value.trim());
  assert.deepEqual(matrix, ['1', '2', '3']);
  assert.match(node, /fail-fast: false/);
  assert.ok(node.includes('COMMANDER_TEST_SHARD: ${{ matrix.shard }}/3'));
  assert.ok(node.includes('Canonical Node test suite (shard ${{ matrix.shard }}/3)'));
  assert.match(node, /Restart persistence race regression\n        if: matrix\.shard == 1/);
  assert.ok(node.includes('node-tests-timing-shard-${{ matrix.shard }}-attempt'));
  assert.ok(
    node.includes(
      'COMMANDER_TEST_JUNIT: ${{ runner.temp }}/node-tests-junit-shard-${{ matrix.shard }}-3.xml'
    )
  );
  assert.ok(!node.includes('$RUNNER_TEMP/node-tests-junit.xml'));

  const rootPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal((rootPackage.scripts.test.match(/--test-shard=/g) || []).length, 1);
  assert.ok(rootPackage.scripts.test.includes('--test-shard="${COMMANDER_TEST_SHARD:-1/1}"'));
  const shardPath =
    'node-tests-junit${COMMANDER_TEST_SHARD:+-shard-${COMMANDER_TEST_SHARD%/*}-${COMMANDER_TEST_SHARD#*/}}.xml';
  assert.equal(
    (rootPackage.scripts.test.match(/node-tests-junit\$\{COMMANDER_TEST_SHARD/g) || []).length,
    2
  );
  assert.ok(rootPackage.scripts.test.includes(shardPath));
  assert.ok(rootPackage.scripts.test.includes(`${shardPath}}.events.jsonl`));
});

test('pr-policy checks out the base policy before classifying the PR', () => {
  const parsed = parseYaml(workflow);
  const steps = parsed.jobs['pr-policy'].steps;
  const pinIndex = steps.findIndex(
    (step) =>
      typeof step.run === 'string' &&
      step.run.includes('git checkout "$POLICY_BASE_SHA" -- .github/scripts/pr-policy.mjs')
  );
  const classifyIndex = steps.findIndex(
    (step) =>
      typeof step.run === 'string' && step.run.trim() === 'node .github/scripts/pr-policy.mjs'
  );
  assert.ok(pinIndex >= 0, 'base policy checkout step must exist');
  assert.ok(classifyIndex >= 0, 'classification step must exist');
  assert.ok(pinIndex < classifyIndex, 'base policy checkout must run before classification');
  assert.equal(
    steps[pinIndex].env?.POLICY_BASE_SHA,
    '${{ github.event.pull_request.base.sha || github.sha }}'
  );
  const restoreIndex = steps.findIndex(
    (step) =>
      typeof step.run === 'string' &&
      step.run.includes('git checkout "$POLICY_HEAD_SHA" -- .github/scripts/pr-policy.mjs')
  );
  const testIndex = steps.findIndex(
    (step) =>
      typeof step.run === 'string' &&
      step.run.includes('node --test .github/scripts/pr-policy.test.mjs')
  );
  assert.ok(restoreIndex >= 0, 'PR policy restore step must exist');
  assert.ok(restoreIndex > classifyIndex, 'PR policy restore must happen after classification');
  assert.ok(testIndex > restoreIndex, 'policy tests must run against the PR policy');
  assert.equal(
    steps[restoreIndex].env?.POLICY_HEAD_SHA,
    '${{ github.event.pull_request.head.sha || github.sha }}'
  );
});

test('pr-policy rejects superseded heads before expensive dependency jobs', async () => {
  const policy = jobBlock(workflow, 'pr-policy');
  assert.match(policy, /name: Resolve live PR state/);
  assert.match(policy, /name: Reject inactive or superseded PR heads before dependency evidence/);
  assert.match(policy, /stop before expensive dependency evidence/);
  assert.equal(prStateScript('pr-policy'), prStateScript('merge-gate'));

  const forkReject = policy.indexOf('name: Reject fork PRs before privileged runner checkout');
  const resolve = policy.indexOf('name: Resolve live PR state');
  const reject = policy.indexOf(
    'name: Reject inactive or superseded PR heads before dependency evidence'
  );
  const checkout = policy.indexOf('- uses: actions/checkout@');
  assert.ok(forkReject >= 0 && resolve > forkReject && reject > resolve && checkout > reject);

  const head = 'a'.repeat(40);
  const { outputs } = await runPrStateScript({
    state: 'open',
    liveHead: 'b'.repeat(40),
    triggeredHead: head,
    jobId: 'pr-policy',
  });
  assert.equal(outputs.admission, 'superseded');
});

test('merge-gate blocks non-success dependencies without re-entering cancelled runs', () => {
  const gate = jobBlock(workflow, 'merge-gate');
  // always() keeps failed or skipped dependencies fail-closed, while
  // !cancelled() prevents a superseded workflow cancellation from queueing
  // this aggregator on the shared runner pool. The live-head admission below
  // is defence in depth for an already-running gate.
  // Draft PRs skip every expensive lane, but this cheap aggregate stays
  // terminal-red instead of becoming pass-equivalent skipped evidence.
  assert.match(gate, /^    if: always\(\) && !cancelled\(\)\s*$/m);
  assert.match(workflow, /^  cancel-in-progress: true\s*$/m);
  const requireStep = stepBlock(gate, 'Require every mandatory job to succeed');
  assert.ok(requireStep, 'merge-gate dependency validation step must exist');
  const script = requireStep
    .match(/^        run: \|\n([\s\S]*)$/m)?.[1]
    .split('\n')
    .map((line) => line.replace(/^          /, ''))
    .join('\n');
  assert.ok(script, 'merge-gate result validation must exist');
  const names = [
    'POLICY_RESULT',
    'QUALITY_RESULT',
    'GITHOOKS_KIT_RESULT',
    'STAGED_GATES_RESULT',
    'NODE_RESULT',
    'NODE_COMPAT_RESULT',
    'NATIVE_RESULT',
    'SECURITY_RESULT',
    'ARTIFACT_RESULT',
    'WORKFLOW_LINT_RESULT',
  ];
  const successful = {
    ...Object.fromEntries(names.map((name) => [name, 'success'])),
    POLICY_LANE: 'code',
  };
  const run = (env) =>
    spawnSync('bash', ['-c', script], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(run(successful).status, 0);
  for (const name of names) {
    for (const result of ['failure', 'skipped', 'cancelled', '']) {
      const execution = run({ ...successful, [name]: result });
      assert.equal(execution.status, 1, `${name}=${result} must block merging`);
      assert.match(execution.stdout + execution.stderr, /merge-gate/);
    }
  }
  // A documentation-only lane is admitted without the heavy matrix, but only
  // when the admission policy itself succeeded.
  const docs = run({
    ...successful,
    POLICY_LANE: 'docs',
    QUALITY_RESULT: 'skipped',
    GITHOOKS_KIT_RESULT: 'skipped',
    NODE_RESULT: 'skipped',
    NODE_COMPAT_RESULT: 'success',
    NATIVE_RESULT: 'skipped',
    SECURITY_RESULT: 'skipped',
    ARTIFACT_RESULT: 'skipped',
  });
  assert.equal(docs.status, 0);
  assert.match(docs.stdout, /documentation-only/);
  assert.equal(
    run({ ...successful, POLICY_LANE: 'docs', NODE_COMPAT_RESULT: 'skipped' }).status,
    1
  );
  assert.equal(
    run({ ...successful, POLICY_LANE: 'docs', NODE_COMPAT_RESULT: 'failure' }).status,
    1
  );
  assert.equal(
    run({ ...successful, POLICY_LANE: 'docs', STAGED_GATES_RESULT: 'skipped' }).status,
    1
  );
  assert.equal(
    run({ ...successful, POLICY_LANE: 'docs', STAGED_GATES_RESULT: 'failure' }).status,
    1
  );
  // An unknown lane fails closed instead of skipping the matrix silently.
  assert.equal(run({ ...successful, POLICY_LANE: 'mystery' }).status, 1);
});

test('merge-gate re-reads the live PR head before accepting dependency evidence', async () => {
  const gate = jobBlock(workflow, 'merge-gate');
  assert.match(gate, /^    if: always\(\) && !cancelled\(\)\s*$/m);
  assert.match(gate, /^    if: .*!cancelled\(\)/m);
  assert.match(gate, /^    permissions:\n      contents: read\n      pull-requests: read\s*$/m);
  assert.match(gate, /name: Resolve live PR state/);
  assert.match(gate, /actions\/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3/);
  assert.match(gate, /core\.setOutput\('triggered_head', triggeredHead\)/);
  assert.match(gate, /core\.setOutput\('live_head', liveHead\)/);
  assert.match(gate, /admission = 'superseded'/);
  assert.match(gate, /name: Reject draft pull request before dependency evidence/);
  assert.match(
    gate,
    /github\.event_name == 'pull_request' && github\.event\.pull_request\.draft == true/
  );
  assert.match(gate, /draft PR is not admitted; ready_for_review reruns exact validation/);
  assert.match(gate, /name: Reject inactive or superseded PR heads before admission evidence/);
  assert.match(gate, /live\/triggered PR head unknown; fail closed without evidence/);
  assert.match(gate, /live PR head superseded this triggered head; fail fast without evidence/);
  assert.match(gate, /PR is closed or merged; fail closed without admission evidence/);
  assert.match(gate, /name: Require every mandatory job to succeed/);
  assert.doesNotMatch(stepBlock(gate, 'Require every mandatory job to succeed'), /^        if: /m);

  const resolve = gate.indexOf('name: Resolve live PR state');
  const reject = gate.indexOf(
    'name: Reject inactive or superseded PR heads before admission evidence'
  );
  const dependencyValidation = gate.indexOf('name: Require every mandatory job to succeed');
  assert.ok(resolve >= 0 && reject > resolve && dependencyValidation > reject);

  const head = 'a'.repeat(40);
  const supersededHead = 'b'.repeat(40);
  for (const [state, liveHead, triggeredHead, expected] of [
    ['closed', head, head, 'inactive'],
    ['open', head, head, 'true'],
    ['open', supersededHead, head, 'superseded'],
    ['', head, head, 'error'],
    ['unknown', head, head, 'error'],
    ['open', '', head, 'error'],
    ['open', head, '', 'error'],
  ]) {
    const { outputs } = await runPrStateScript({ state, liveHead, triggeredHead });
    assert.equal(outputs.admission, expected, `state ${JSON.stringify(state)}`);
    assert.equal(outputs.live_head, liveHead);
    assert.equal(outputs.triggered_head, triggeredHead);
  }
});

test('CI runs canonical quality, full test and Rust verification commands', () => {
  const ciLocal = fs.readFileSync(path.join(ROOT, 'scripts/ci-local.mjs'), 'utf8');
  const qualityJob = jobBlock(workflow, 'quality');
  const securityJob = jobBlock(workflow, 'security');

  assert.match(qualityJob, /scripts\/ci\/install-ci-tool\.sh actionlint/);
  assert.match(qualityJob, /run: node scripts\/ci-local\.mjs --profile quality/);
  assert.match(securityJob, /scripts\/ci\/install-ci-tool\.sh gitleaks zizmor cargo-audit/);
  assert.match(securityJob, /node scripts\/ci-local\.mjs --profile security/);
  assert.match(workflow, /run: npm test/);

  assert.match(ciLocal, /'npm', 'run', '--silent', 'lint'/);
  assert.match(ciLocal, /'npm', 'run', '--silent', 'typecheck'/);
  assert.match(ciLocal, /'diff', '--check', range\.baseSha, range\.headSha/);
  assert.match(ciLocal, /'actionlint', '-config-file', '\.github\/actionlint\.yaml'/);
  assert.match(ciLocal, /\/\\\.ya\?ml\$\//);
  assert.match(ciLocal, /'shellcheck', '--severity=warning', '-x'/);
  assert.match(ciLocal, /'node', 'scripts\/ci\/check-repo-hygiene\.mjs'/);
  assert.match(ciLocal, /'node', 'scripts\/ci\/check-wrangler-hardening\.mjs', '--check'/);
  assert.match(ciLocal, /'node', 'scripts\/ci\/check-codeql-upload-gate\.mjs'/);
  assert.match(ciLocal, /'gitleaks', 'dir', '\.', '--no-banner', '--redact', '--exit-code', '1'/);
  assert.match(ciLocal, /'zizmor', '--offline', '--no-progress'/);
  assert.match(ciLocal, /'python3', 'scripts\/lint_workflow_policy\.py', '--check'/);
  assert.match(ciLocal, /'cargo-audit', 'audit'/);
  assert.match(ciLocal, /'node', 'scripts\/ci\/npm-audit-check\.mjs'/);
  assert.match(ciLocal, /'node', 'scripts\/ci\/npm-audit-check\.mjs', 'packages\/mcp-cloudflare'/);
  assert.match(
    ciLocal,
    /'node', 'scripts\/ci\/npm-audit-check\.mjs', 'integrations\/chatgpt-sites-commander'/
  );
  assert.match(ciLocal, /'node', '--test', 'tests\/ci\/dependency-audit-provenance\.test\.mjs'/);
  assert.ok(
    ciLocal.indexOf("'tests/ci/dependency-audit-provenance.test.mjs'") <
      ciLocal.indexOf("'scripts/ci/npm-audit-check.mjs'"),
    'public dependency provenance must be checked before audit egress'
  );
  assert.match(workflow, /rustup\" toolchain list \| grep -F '1\.98\.0-'/);
  assert.match(workflow, /printf '%s\\n' \"\$HOME\/\.cargo\/bin\" >> \"\$GITHUB_PATH\"/);
  assert.match(workflow, /cargo fmt --all -- --check/);
  assert.match(workflow, /cargo clippy --workspace --all-targets --locked -- -D warnings/);
  assert.match(workflow, /cargo test --workspace --locked/);
  // The high-severity floor moved into the checker; pin it at the source so a
  // future edit cannot quietly downgrade the gate to informational output.
  const auditChecker = fs.readFileSync(path.join(ROOT, 'scripts/ci/npm-audit-check.mjs'), 'utf8');
  assert.match(auditChecker, /'audit', '--json', '--audit-level=high'/);
  assert.doesNotMatch(
    workflow,
    /--package-lock=false/,
    'CI must not install tools without a committed package-lock.json'
  );
  assert.match(
    workflow,
    /cp scripts\/ci\/audit-npm\/package\.json scripts\/ci\/audit-npm\/package-lock\.json "\$RUNNER_TEMP\/commander-audit-npm\/"/
  );
  assert.match(
    workflow,
    /npm ci --prefix "\$RUNNER_TEMP\/commander-audit-npm" --ignore-scripts --no-audit --no-fund/
  );
  const auditNpmLock = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'scripts/ci/audit-npm/package-lock.json'), 'utf8')
  );
  assert.equal(auditNpmLock.packages['node_modules/npm']?.version, '12.2.3');
  assert.match(
    auditNpmLock.packages['node_modules/npm']?.integrity ?? '',
    /^sha(256|384|512)-/,
    'audit-npm lockfile must record an integrity digest for node_modules/npm'
  );
  for (const [pkgPath, pkg] of Object.entries(auditNpmLock.packages)) {
    if (pkgPath === '') continue;
    if (pkg.inBundle) {
      assert.ok(
        pkgPath.startsWith('node_modules/npm/node_modules/'),
        `bundled package ${pkgPath} must live under integrity-pinned node_modules/npm`
      );
      continue;
    }
    assert.match(
      pkg.integrity ?? '',
      /^sha(256|384|512)-/,
      `audit-npm lockfile package ${pkgPath} must record an integrity digest`
    );
  }
  assert.match(
    workflow,
    /export PATH="\$RUNNER_TEMP\/commander-audit-npm\/node_modules\/\.bin:\$PATH"/
  );
  assert.match(workflow, /test "\$\(npm --version\)" = "12\.2\.3"/);
  assert.match(workflow, /scripts\/build-native-release-artifact\.sh/);
  assert.match(workflow, /--require-native/);
  assert.match(workflow, /node-compat:/);
  assert.match(workflow, /node-version: '22\.22\.1'/);
  assert.match(workflow, /node scripts\/ci\/native-gateway-smoke\.mjs \"\$COMMANDERD\"/);
});

test('first-party workflows pin third-party actions to immutable commits', () => {
  for (const source of [workflow, artifactWorkflow]) {
    const uses = [...source.matchAll(/^\s*- uses:\s+([^\s#]+)\s*$/gm)].map((match) => match[1]);
    assert.ok(uses.length > 0);
    for (const action of uses) {
      assert.match(action, /^[^@]+@[0-9a-f]{40}$/);
    }
  }
});

test('checkout stays pinned to canonical v7.0.1 SHA across core workflows', () => {
  const canonicalCheckout = '3d3c42e5aac5ba805825da76410c181273ba90b1';
  for (const source of [workflow, artifactWorkflow]) {
    const checkouts = [...source.matchAll(/actions\/checkout@([0-9a-f]{40})/g)].map(
      (match) => match[1]
    );
    assert.ok(checkouts.length > 0);
    for (const sha of checkouts) {
      assert.equal(sha, canonicalCheckout);
    }
  }
});

test('node compatibility gate proves the SQLite FTS5 capability Commander requires', () => {
  const compat = jobBlock(workflow, 'node-compat');
  assert.match(compat, /CREATE VIRTUAL TABLE .* USING fts5/);
  assert.match(compat, /FTS5_OK/);
});

test('parallel Node compatibility gate runs after quality+security and a skipped compatibility suite still blocks the merge gate', () => {
  const compat = jobBlock(workflow, 'node-compat');
  // Ephemeral OCI ARC pods isolate CPU per job, so node-compat runs in parallel with node-tests.
  assert.match(compat, /^    needs: \[pr-policy, quality, security\]\s*$/m);
  // A failed quality/security gate skips the compatibility rerun; the merge gate
  // treats that skipped result as a block, so the PR still cannot merge.
  assert.match(
    compat,
    /needs\.quality\.result == 'success' && needs\.security\.result == 'success'/
  );
  assert.match(compat, /needs\.pr-policy\.result == 'success'/);
  assert.match(compat, /needs\.pr-policy\.outputs\.lane == 'code'/);
  assert.match(compat, /needs\.pr-policy\.outputs\.lane == 'docs'/);
  assert.match(compat, /Docs-only required compatibility receipt/);
  // Every expensive node-compat step is conditional: docs must never install or test Node.
  assert.equal((compat.match(/if: needs\.pr-policy\.outputs\.lane == 'code'/g) || []).length, 5);
  assert.match(compat, /github\.event\.pull_request\.draft != true/);
  assert.match(compat, /github\.event_name != 'pull_request'/);
  assert.doesNotMatch(compat, /continue-on-error/);
  assert.match(compat, /npm test/);
  const gate = jobBlock(workflow, 'merge-gate');
  assert.match(gate, /NODE_COMPAT_RESULT: \$\{\{ needs\.node-compat\.result \}\}/);
  assert.match(gate, /if \[ "\$result" != "success" \]/);
});

test('minimum Node compatibility gate matches package and release runtime authority', () => {
  const rootPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPackage.engines.node, '>=22.22.1');

  for (const pkg of [
    'policy',
    'files',
    'audit',
    'jobs',
    'ingress',
    'protocol',
    'ingress-openai-tunnel',
  ]) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'packages', pkg, 'package.json'), 'utf8')
    );
    assert.equal(manifest.engines.node, rootPackage.engines.node, `${pkg} Node engine drift`);
  }

  const sourceBuilder = fs.readFileSync(
    path.join(ROOT, 'scripts/build-runtime-from-source.sh'),
    'utf8'
  );
  const releaseBuilder = fs.readFileSync(
    path.join(ROOT, 'scripts/build-release-artifact.sh'),
    'utf8'
  );
  assert.match(sourceBuilder, /\"node_min\": \"22\.22\.1\"/);
  assert.match(releaseBuilder, /node_min: '22\.22\.1'/);
  assert.match(jobBlock(workflow, 'node-compat'), /node-version: '22\.22\.1'/);
});

test('nonpublishing artifact smoke uses the isolated pinned Zig backend for every event', () => {
  const smoke = jobBlock(workflow, 'artifact-smoke');
  // OCI cutover (#143): the smoke runs on the isolated ephemeral lane, never
  // on a shared host lane or a privileged publisher lane.
  assertOciFallbackSelector(smoke, 'artifact-smoke');
  // The job's fork guard may reference the event; the build steps must not
  // select a privileged artifact-builder or switch backend at runtime.
  const smokeExecution = smoke
    .split('\n')
    .filter((line) => !/^    if: /.test(line))
    .join('\n');
  assert.doesNotMatch(smokeExecution, /artifact-builder|github\.event_name|GITHUB_EVENT_NAME/);
  assert.match(smoke, /^          COMMANDER_NATIVE_BUILD_IMAGE: ''\s*$/m);
  assert.match(
    smoke,
    /^          COMMANDER_NATIVE_ZIG_TARGET: 'x86_64-unknown-linux-gnu\.2\.36'\s*$/m
  );
  assert.match(smoke, /COMMANDER_NATIVE_GLIBC_MAX: '2\.36'/);
  assert.match(smoke, /rustc -V.*== 1\.98\.0/);
  assert.match(smoke, /zig version.*== 0\.16\.0/);
  assert.match(smoke, /cargo-zigbuild -V.*== 0\.23\.4/);
  assert.doesNotMatch(smoke, /docker|contents: write/);
});

test('isolated artifact smoke retains native installation and gateway assertions', () => {
  const smoke = jobBlock(workflow, 'artifact-smoke');
  assert.match(smoke, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(smoke, /scripts\/build-native-release-artifact\.sh "\$SOURCE_SHA" dist-ci/);
  assert.match(smoke, /--sha256="\$ARTIFACT_SHA"/);
  assert.match(smoke, /--expected-sha="\$SOURCE_SHA"/);
  assert.match(smoke, /--require-native/);
  assert.match(smoke, /tar -xzf "\$ARTIFACT" -C "\$EXTRACTED"/);
  assert.match(smoke, /test -x "\$COMMANDERD"/);
  assert.match(smoke, /node scripts\/ci\/native-gateway-smoke\.mjs "\$COMMANDERD"/);
});

test('release artifacts build isolated after admission and publish only from the trusted group', () => {
  const build = jobBlock(artifactWorkflow, 'build');
  // The explicit release dispatch rides the Commander OCI pool with the
  // pinned Zig backend; the trusted publisher host never builds.
  assert.match(
    build,
    /^    runs-on:\n      group: commander-ci-ephemeral\n      labels: commander-ci-oci\s*$/m
  );
  // Full release builds are explicit; PR/main source verification remains CI.
  assert.doesNotMatch(artifactWorkflow, /^  pull_request:\s*$/m);
  assert.doesNotMatch(artifactWorkflow, /^  push:\s*$/m);
  assert.match(build, /^    needs: \[preflight\]\s*$/m);
  assert.match(
    build,
    /uses: Swatinem\/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0[^\n]*\n        with:\n(?:[^\n]*\n)*?          cache-targets: false\n          cache-bin: false/
  );
  assert.doesNotMatch(build, /runs-on: .*artifact-(pr|builder)/);
  assert.match(build, /^          COMMANDER_NATIVE_BUILD_IMAGE: ''\s*$/m);
  assert.match(
    build,
    /COMMANDER_NATIVE_ZIG_TARGET: \$\{\{ format\('\{0\}\.2\.36', matrix\.target\) \}\}/
  );
  const stage = jobBlock(artifactWorkflow, 'stage');
  assert.match(
    stage,
    /if: github\.event_name == 'workflow_dispatch' && inputs\.release_tag != ''/
  );
  assert.match(stage, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(stage, /RELEASE_TAG: \$\{\{ inputs\.release_tag \}\}/);
  assert.match(stage, /release_tag is not v<semver>/);
  assert.doesNotMatch(stage, /github\.event_name == 'push'/);
  assert.match(
    stage,
    /^    runs-on:\n      group: commander-release-publisher\n      labels: \[self-hosted, Linux, ARM64, artifact-builder, commander-publisher-rootless\]\s*$/m
  );
  assert.doesNotMatch(stage, /commander-ci-ephemeral/);
  for (const isolated of ['attest', 'publish']) {
    const block = jobBlock(artifactWorkflow, isolated);
    assert.match(
      block,
      /if: github\.event_name == 'workflow_dispatch' && inputs\.release_tag != ''/
    );
    assert.doesNotMatch(block, /actions\/checkout/);
    assert.doesNotMatch(block, /github\.event_name == 'push'/);
    assert.match(
      block,
      /^    runs-on:\n      group: commander-release-publisher\n      labels: \[self-hosted, Linux, ARM64, artifact-builder, commander-publisher-rootless\]\s*$/m
    );
    assert.doesNotMatch(block, /commander-ci-ephemeral/);
  }
});

test('version ownership and cheap gates run before expensive CI work', () => {
  const policy = jobBlock(workflow, 'pr-policy');
  assert.match(policy, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(policy, /fetch-depth: 0/);
  assert.match(policy, /BASE_SHA: \$\{\{ github\.event\.before \}\}/);
  assert.match(
    policy,
    /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/
  );
  assert.match(policy, /if: steps\.scope\.outputs\.lane == 'code'/);
  assert.match(policy, /node scripts\/check-version-sync\.mjs/);
  assert.match(policy, /node scripts\/ci\/release-tag-ownership\.mjs/);
  for (const job of ['node-tests', 'native', 'artifact-smoke']) {
    assert.match(jobBlock(workflow, job), /^    needs: \[pr-policy, quality, security\]\s*$/m, job);
  }
});

test('source scans ignore metadata-only events while screenshot corrections remain valid', () => {
  const codeql = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
  const ui = fs.readFileSync(path.join(ROOT, '.github/workflows/ui-showcase.yml'), 'utf8');
  assert.match(codeql, /types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.doesNotMatch(codeql, /types:.*(?:edited|labeled|unlabeled)/);
  const pushPaths = codeql
    .split('  push:\n')[1]
    ?.split('  pull_request:\n')[0]
    ?.split('    paths:\n')[1];
  const prTrigger = codeql.split('  pull_request:\n')[1]?.split('  schedule:\n')[0];
  assert.ok(pushPaths);
  assert.ok(prTrigger);
  assert.doesNotMatch(
    prTrigger,
    /^\s+paths(?:-ignore)?:/m,
    'pull_request trigger must not use top-level path filters that deadlock required checks'
  );
  const scopeStep = codeql
    .split('- name: Detect relevant file changes\n')[1]
    ?.split('\n      - name: ')[0];
  assert.ok(
    scopeStep,
    'CodeQL must gate PR analysis via an in-job Detect relevant file changes step'
  );
  assert.ok(
    scopeStep.includes('.github/workflows/*|.github/actions/*'),
    'PR scope filter must cover workflow and action paths'
  );
  for (const extension of ['js', 'jsx', 'cjs', 'mjs', 'ts', 'tsx', 'cts', 'mts', 'html']) {
    assert.ok(pushPaths.includes(`'**/*.${extension}'`), `CodeQL must cover .${extension} sources`);
    assert.ok(
      scopeStep.includes(`*.${extension}`),
      `PR scope filter must cover .${extension} sources`
    );
  }
  assert.ok(
    pushPaths.includes("'**/tsconfig*.json'"),
    'TypeScript extraction config must trigger scans'
  );
  assert.ok(
    scopeStep.includes('tsconfig*.json|*/tsconfig*.json'),
    'PR scope filter must cover TypeScript extraction configs'
  );
  assert.ok(
    scopeStep.includes('package.json|*/package.json|package-lock.json|*/package-lock.json'),
    'PR scope filter must cover package manifests'
  );
  assert.ok(
    pushPaths.includes("'!docs/graph/agent-graph.html'"),
    'generated graph data needs no duplicate scan'
  );
  assert.ok(
    scopeStep.includes('docs/graph/agent-graph.html)'),
    'PR scope filter must skip generated agent-graph HTML'
  );
  assert.match(ui, /types:.*edited/);
  assert.match(ui, /github\.event\.changes\.body != null/);
  assert.match(ui, /cancel-in-progress: true/);
  assert.match(ui, /group: commander-ui-showcase-\$\{\{ github\.event\.pull_request\.number \}\}/);
});

test('ignored PR title edits cannot replace a pending or running UI evidence check', () => {
  const ui = fs.readFileSync(path.join(ROOT, '.github/workflows/ui-showcase.yml'), 'utf8');
  const group = ui.match(/^  group: (.+)$/m)?.[1];
  assert.match(
    group,
    /-\$\{\{ github\.event\.action == 'edited' && github\.event\.changes\.body == null && github\.run_id \|\| 'evidence' \}\}$/
  );
  assert.match(ui, /^  cancel-in-progress: true$/m);
  assert.match(ui, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(ui, /github\.event\.action != 'edited' \|\| github\.event\.changes\.body != null/);
});

test('trusted publisher accepts tag code only after binding it to the exact main dispatch history', () => {
  const stage = jobBlock(artifactWorkflow, 'stage');
  const mainCheckout = stage.indexOf('ref: ${{ github.sha }}');
  const ancestryLatch = stage.indexOf(
    'git merge-base --is-ancestor "$SOURCE_SHA" "$DISPATCH_SHA"'
  );
  const tagCheckout = stage.indexOf('git checkout --detach "$SOURCE_SHA"');
  const firstTagScript = Math.min(
    ...['node scripts/check-version-sync.mjs', 'scripts/ci/install-ci-tool.sh gh'].map((needle) =>
      stage.indexOf(needle)
    )
  );
  assert.ok(mainCheckout >= 0);
  assert.ok(mainCheckout < ancestryLatch && ancestryLatch < tagCheckout);
  assert.ok(tagCheckout < firstTagScript);
  assert.match(stage, /test "\$\(git rev-parse 'HEAD\^\{commit\}'\)" = "\$DISPATCH_SHA"/);
  assert.match(stage, /--main-ref="\$MAIN_SHA"/);
  assert.doesNotMatch(stage, /http\.extraheader|ref: \$\{\{ inputs\.release_tag \}\}/);
});

test('trusted publisher smoke never checks out code or carries release credentials', () => {
  const smoke = fs.readFileSync(
    path.join(ROOT, '.github/workflows/release-publisher-smoke.yml'),
    'utf8'
  );
  assert.match(smoke, /permissions:\n  contents: read/);
  assert.match(smoke, /group: commander-release-publisher/);
  assert.doesNotMatch(smoke, /actions\/checkout|contents: write|GH_TOKEN|secrets\./);
});

test('pull-request CI never routes native execution through a generic heavy lane', () => {
  // OCI cutover (#143): PR native execution runs on the isolated ephemeral
  // lane; the generic heavy lane stays out of the PR path.
  const native = jobBlock(workflow, 'native');
  assertOciFallbackSelector(native, 'native');
  assert.doesNotMatch(native, /runs-on: \[self-hosted, Linux, X64, heavy\]/);

  const smoke = jobBlock(workflow, 'artifact-smoke');
  assertOciFallbackSelector(smoke, 'artifact-smoke');
  assert.doesNotMatch(smoke, /runs-on: \[self-hosted, Linux, X64, heavy\]/);
});

test('CI validates pull requests without unsafe trigger or credential persistence', () => {
  assert.match(workflow, /^  pull_request:\s*$/m);
  assert.doesNotMatch(workflow, /pull_request_target/);
  const permissions = parseYaml(workflow).permissions;
  assert.equal(permissions.contents, 'read');
  assert.equal(permissions['pull-requests'], undefined);
  assert.doesNotMatch(workflow, /persist-credentials:\s*true/);
  assert.doesNotMatch(workflow, /^\s+cache:\s*npm\s*$/m);

  const push = workflow.match(/^  push:\n([\s\S]*?)(?=^  pull_request:)/m)?.[1] ?? '';
  assert.match(push, /^    branches: \[main\]\s*$/m);
  assert.doesNotMatch(push, /joep12\//);
});

test('CodeQL prepares pinned Node before TypeScript extraction', () => {
  const codeql = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
  const setup = codeql.indexOf('uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce');
  const initialize = codeql.indexOf('uses: github/codeql-action/init@');
  assert.ok(setup >= 0 && setup < initialize, 'Node must be available before CodeQL extraction');
  assert.match(codeql.slice(setup, initialize), /node-version: '22\.23\.2'/);
});

test('CodeQL scans pull requests on the isolated OCI runner lane', () => {
  const codeql = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
  const analyze = jobBlock(codeql, 'analyze');
  assert.match(codeql, /^  pull_request:\s*$/m);
  assertOciFallbackSelector(analyze, 'analyze');
  assert.doesNotMatch(analyze, /ubuntu-latest|pr-isolated|heavy-ci|labels:.*heavy/);
  assert.match(codeql, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(codeql, /persist-credentials: false/);
  assert.match(analyze, /paths-ignore:/);
  assert.match(analyze, /- vendor/);
});

test('CodeQL keeps isolated OCI selection and bounded resources', () => {
  const codeql = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
  const analyze = jobBlock(codeql, 'analyze');
  assertOciFallbackSelector(analyze, 'analyze');
  assert.match(analyze, /^      max-parallel: 1\s*$/m);
  // Both phases need explicit bounds: the host may advertise more RAM/CPUs
  // than the runner's cgroup permits.
  for (const phase of ['init', 'analyze']) {
    const step =
      analyze.match(
        new RegExp(
          `uses: github/codeql-action/${phase}@[^\\n]+\\n        with:([\\s\\S]*?)(?=^      -|$(?![\\s\\S]))`,
          'm'
        )
      )?.[1] || '';
    assert.match(step, /^          ram: 3072\s*$/m, phase);
    assert.match(step, /^          threads: 1\s*$/m, phase);
  }
});

test('shared privileged runners reject fork PR payloads before checkout', () => {
  // The guard may sit behind the admission lane and the draft check, but the
  // same-repository rule must stay in every job that touches pull-request code.
  const guard =
    /^    if: .*github\.event_name != 'pull_request' \|\| \(?github\.event\.pull_request\.head\.repo\.full_name == github\.repository/m;
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  for (const name of [
    'quality',
    'githooks-kit',
    'node-tests',
    'node-compat',
    'native',
    'security',
    'artifact-smoke',
  ]) {
    assert.match(jobBlock(ci, name), guard, name);
  }
  const gate = jobBlock(ci, 'merge-gate');
  assert.match(gate, /if: always\(\)/);
  const codeql = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
  assert.match(jobBlock(codeql, 'analyze'), guard);
  const artifacts = fs.readFileSync(
    path.join(ROOT, '.github/workflows/release-artifact.yml'),
    'utf8'
  );
  assert.match(jobBlock(artifacts, 'build'), guard);
});
