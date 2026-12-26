import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  changedFiles,
  focusedTests,
  jqRequired,
  jqSatisfies,
  nodeSatisfies,
  parseJqVersion,
  parsePushLine,
  testEnv,
} from '../../scripts/prepush.mjs';
import {
  buildChecks,
  checkCleanWorktree,
  parseArgs,
  preflightTools,
  readTreeStamp,
  runCiLocal,
  writeTreeStamp,
} from '../../scripts/ci-local.mjs';

test('parseJqVersion reads jq --version output', () => {
  assert.deepEqual(parseJqVersion('jq-1.6\n'), { major: 1, minor: 6 });
  assert.deepEqual(parseJqVersion('jq-1.7.1'), { major: 1, minor: 7 });
  assert.equal(parseJqVersion('not jq'), null);
});

test('standalone script tests widen pre-push and run in canonical release gates', () => {
  const files = ['scripts/ci/version-sync-regression.test.mjs'];
  for (const file of files) assert.equal(focusedTests([file]), null);
  assert.equal(focusedTests([...files, 'scripts/ci/check-sources.mjs']), null);
  const { scripts } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
  );
  for (const command of ['test', 'test:release']) {
    assert.match(scripts[command], /scripts\/ci\/\*\.test\.mjs/);
  }
  assert.match(
    scripts.test,
    /tests\/browser\/\*\.test\.mjs/,
    'widened pre-push runs browser tests'
  );
});

test('jqSatisfies requires jq >= 1.7', () => {
  assert.equal(jqSatisfies({ major: 1, minor: 6 }), false);
  assert.equal(jqSatisfies({ major: 1, minor: 7 }), true);
  assert.equal(jqSatisfies({ major: 2, minor: 0 }), true);
  assert.equal(jqSatisfies(null), false);
});

test('focusedTests maps changed paths to test files without inventing any', () => {
  const dirs = { 'tests/gateway': ['a.test.mjs', 'notes.md'], 'tests/ci': ['b.test.mjs'] };
  const exists = (p) => p in dirs || p === 'tests/jobs/x.test.mjs';
  const list = (d) => dirs[d];
  const out = focusedTests(
    [
      'packages/gateway/src/x.mjs',
      'scripts/ci/y.mjs',
      'tests/jobs/x.test.mjs',
      'tests/../evil.test.mjs',
    ],
    exists,
    list
  );
  assert.deepEqual(out, [
    'tests/ci/b.test.mjs',
    'tests/gateway/a.test.mjs',
    'tests/jobs/x.test.mjs',
  ]);
});

test("focusedTests maps the gate's own tooling and fails closed on unknown scripts", () => {
  const dirs = { 'tests/ci': ['b.test.mjs'] };
  const exists = (p) => p in dirs;
  const list = (d) => dirs[d];
  assert.deepEqual(focusedTests(['scripts/prepush.mjs'], exists, list), ['tests/ci/b.test.mjs']);
  assert.deepEqual(focusedTests(['scripts/local-verify.mjs', '.husky/pre-push'], exists, list), [
    'tests/ci/b.test.mjs',
  ]);
  assert.equal(focusedTests(['scripts/generate-agent-graph.mjs'], exists, list), null);
  assert.equal(focusedTests(['scripts/other/new.mjs'], exists, list), null);
});

test('focusedTests covers packages with shared test directories and fails closed on unknown packages', () => {
  const dirs = {
    'tests/targets': ['cua-spaces-mcp.test.mjs'],
    'tests/ingress': ['pendo-mcp-analytics.test.mjs', 'registry.test.mjs'],
    'tests/browser': ['operator.test.mjs'],
    'tests/gateway': ['connect-web.test.mjs'],
    'tests/execution': ['runtime.test.mjs'],
  };
  const exists = (p) => p in dirs;
  const list = (p) => dirs[p];
  assert.deepEqual(focusedTests(['packages/computer/src/cua-spaces-mcp.js'], exists, list), [
    'tests/targets/cua-spaces-mcp.test.mjs',
  ]);
  assert.deepEqual(focusedTests(['packages/mcp-cloudflare/src/server.mjs'], exists, list), [
    'tests/ingress/pendo-mcp-analytics.test.mjs',
    'tests/ingress/registry.test.mjs',
  ]);
  assert.deepEqual(focusedTests(['packages/ingress-openai-tunnel/src/runtime.mjs'], exists, list), [
    'tests/ingress/pendo-mcp-analytics.test.mjs',
    'tests/ingress/registry.test.mjs',
  ]);
  assert.deepEqual(focusedTests(['packages/operator-web/src/app.mjs'], exists, list), [
    'tests/browser/operator.test.mjs',
    'tests/gateway/connect-web.test.mjs',
  ]);
  assert.deepEqual(focusedTests(['packages/execution-workspace/src/index.js'], exists, list), [
    'tests/execution/runtime.test.mjs',
  ]);
  assert.equal(focusedTests(['packages/unknown/src/app.js'], exists, list), null);
  assert.equal(
    focusedTests(['packages/gateway/src/x.mjs'], () => false, list),
    null,
    'missing test dir must widen the suite'
  );
});

test('focusedTests treats manifest edits, missing test files and empty mapped suites as unscoped', () => {
  const dirs = { 'tests/ingress': [], 'tests/ci': ['prepush.test.mjs'] };
  const exists = (p) => p in dirs;
  const list = (p) => dirs[p];
  for (const file of ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.npmrc']) {
    assert.equal(focusedTests([file], exists, list), null, file);
  }
  assert.equal(focusedTests(['tests/ci/deleted.test.mjs'], exists, list), null);
  assert.equal(
    focusedTests(['packages/mcp-cloudflare/src/server.mjs'], exists, list),
    null,
    'existing directory without any tests must widen scope'
  );
});

test('focusedTests fails closed for workflow YAML, shell, Rust and unknown config changes', () => {
  const exists = (p) => p === 'tests/ci';
  const list = () => ['prepush.test.mjs'];
  for (const file of [
    '.github/workflows/ci.yml',
    'scripts/release.sh',
    'crates/commanderd/src/main.rs',
    'config/policy.yaml',
    'tests/ci/fixture.json',
  ]) {
    assert.equal(focusedTests([file], exists, list), null, file);
  }
  assert.deepEqual(focusedTests(['README.md', 'docs/audit/notes.md'], exists, list), []);
  assert.equal(focusedTests(['README.md', '.github/workflows/ci.yml'], exists, list), null);
});

test('nodeSatisfies requires Node >=22.22.1, not just major 22', () => {
  assert.equal(nodeSatisfies('22.0.0'), false);
  assert.equal(nodeSatisfies('22.22.0'), false);
  assert.equal(nodeSatisfies('22.22.1'), true);
  assert.equal(nodeSatisfies('22.23.0'), true);
  assert.equal(nodeSatisfies('23.0.0'), true);
  assert.equal(nodeSatisfies('21.9.9'), false);
});

test('changedFiles returns null when no main ref resolves', () => {
  const fails = () => ({ status: 1, stdout: '' });
  assert.equal(changedFiles(fails), null);
  const ok = (args) =>
    args[0] === 'merge-base' ? { status: 0, stdout: 'abc123\n' } : { status: 0, stdout: 'a.mjs\n' };
  assert.deepEqual(changedFiles(ok), ['a.mjs']);
});

test('jq is required for --all, a widened scope, or a tests/ci selection', () => {
  assert.equal(jqRequired(true, []), true);
  assert.equal(jqRequired(false, null), true);
  assert.equal(jqRequired(false, ['tests/ci/x.test.mjs']), true);
  assert.equal(jqRequired(false, ['tests/deploy/x.test.mjs']), false);
  assert.equal(jqRequired(false, []), false);
});

test('testEnv isolates the suite from host telemetry and APM injection', () => {
  const env = testEnv();
  assert.equal(env.COMMANDER_TEST_ISOLATED, '1');
  assert.equal(env.DESKTOP_COMMANDER_DISABLE_TELEMETRY, '1');
  assert.equal(env.DD_TRACE_ENABLED, 'false');
  assert.equal(
    Object.keys(env).some(
      (key) => key.startsWith('COMMANDER_') && key !== 'COMMANDER_TEST_ISOLATED'
    ),
    false
  );
});

test('parsePushLine only accepts a real remote pre-image', () => {
  const sha = 'a'.repeat(40);
  const zero = '0'.repeat(40);
  assert.equal(parsePushLine(`refs/heads/x ${sha} refs/heads/x ${sha}`), sha);
  assert.equal(parsePushLine(`refs/heads/x ${sha} refs/heads/x ${zero}`), null);
  assert.equal(parsePushLine(''), null);
  assert.equal(parsePushLine('not a push line'), null);
});

test('ci-local parseArgs supports selectable profiles and rejects bypass or unknown flags', () => {
  assert.deepEqual(parseArgs([]), { profile: 'all', noStamp: false, remotePre: null });
  assert.deepEqual(parseArgs(['--profile', 'quality']), {
    profile: 'quality',
    noStamp: false,
    remotePre: null,
  });
  assert.deepEqual(parseArgs(['--profile=security']), {
    profile: 'security',
    noStamp: false,
    remotePre: null,
  });
  assert.deepEqual(parseArgs(['--profile', 'prepush', '--no-stamp']), {
    profile: 'prepush',
    noStamp: true,
    remotePre: null,
  });
  for (const bad of ['--skip', '--no-verify', '--bypass', '--fast', '--profile=unknown']) {
    const parsed = parseArgs([bad]);
    assert.ok(parsed.error, `${bad} must be rejected fail-closed`);
  }
});

test('ci-local checkCleanWorktree blocks dirty worktrees and accepts clean ones', () => {
  const dirty = checkCleanWorktree({
    run: () => ({ status: 0, stdout: ' M scripts/ci-local.mjs\n?? scratch.txt\n', stderr: '' }),
  });
  assert.equal(dirty.ok, false);
  assert.match(dirty.detail, /dirty worktree/i);

  const clean = checkCleanWorktree({
    run: () => ({ status: 0, stdout: '', stderr: '' }),
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.dirty, []);
});

test('ci-local preflightTools fails closed on missing tools and directs to install-ci-tool.sh', () => {
  const missingAll = preflightTools('prepush', {
    nodeVersion: '22.0.0',
    run: () => ({ status: 127, stdout: '', stderr: 'not found' }),
  });
  assert.ok(missingAll.some((p) => p.startsWith('env/node:')));
  assert.ok(
    missingAll.some(
      (p) => p.startsWith('env/jq:') && p.includes('scripts/ci/install-ci-tool.sh jq')
    )
  );
  assert.ok(
    missingAll.some(
      (p) =>
        p.startsWith('env/actionlint:') && p.includes('scripts/ci/install-ci-tool.sh actionlint')
    )
  );
  assert.ok(missingAll.some((p) => p.startsWith('env/shellcheck:')));
  assert.ok(
    missingAll.some(
      (p) => p.startsWith('env/gitleaks:') && p.includes('scripts/ci/install-ci-tool.sh gitleaks')
    )
  );
  assert.ok(
    missingAll.some(
      (p) => p.startsWith('env/zizmor:') && p.includes('scripts/ci/install-ci-tool.sh zizmor')
    )
  );

  const ok = preflightTools('prepush', {
    nodeVersion: '22.23.2',
    run: (cmd) =>
      cmd === 'jq'
        ? { status: 0, stdout: 'jq-1.7.1\n', stderr: '' }
        : { status: 0, stdout: 'ok\n', stderr: '' },
  });
  assert.deepEqual(ok, []);
});

test('ci-local buildChecks keeps full parity between CI profiles and local prepush', () => {
  const opts = {
    workflows: ['.github/workflows/ci.yml'],
    shellScripts: ['scripts/ci/install-ci-tool.sh'],
  };
  const quality = buildChecks('quality', opts);
  const security = buildChecks('security', opts);
  const prepush = buildChecks('prepush', opts);

  const qualityClasses = quality.map((c) => c.cls);
  for (const cls of [
    'quality/lint',
    'quality/typecheck',
    'quality/agent-graph',
    'quality/convergence',
    'quality/diff-check',
    'quality/actionlint',
    'quality/repo-hygiene',
    'ci/codeql-upload-gate',
    'quality/shellcheck',
  ]) {
    assert.ok(qualityClasses.includes(cls), `quality profile missing ${cls}`);
  }

  const securityClasses = security.map((c) => c.cls);
  for (const cls of [
    'security/dependency-audit-provenance',
    'security/npm-audit-root',
    'security/npm-audit-mcp-cloudflare',
    'security/gitleaks',
    'security/zizmor',
  ]) {
    assert.ok(securityClasses.includes(cls), `security profile missing ${cls}`);
  }

  const prepushClasses = prepush.map((c) => c.cls);
  for (const cls of [...qualityClasses, ...securityClasses, 'node-tests']) {
    assert.ok(prepushClasses.includes(cls), `prepush profile missing ${cls}`);
  }
  const nodeTestsCheck = prepush.find((c) => c.cls === 'node-tests');
  assert.deepEqual(nodeTestsCheck.cmd, ['npm', 'test'], 'prepush runs full npm test by default');
});

test('ci-local writes and reuses tree-hash stamps only on clean matching trees', (t) => {
  const gitDir = mkdtempSync(path.join(os.tmpdir(), 'commander-ci-stamp-'));
  t.after(() => rmSync(gitDir, { recursive: true, force: true }));

  const treeA = 'a'.repeat(40);
  const headA = 'b'.repeat(40);
  const treeB = 'c'.repeat(40);

  writeTreeStamp(gitDir, { tree: treeA, head: headA, profile: 'prepush' });
  const stamp = readTreeStamp(gitDir);
  assert.equal(stamp?.tree, treeA);
  assert.equal(stamp?.head, headA);
  assert.equal(stamp?.ok, true);

  const executed = [];
  const makeStubRun =
    (tree, dirty = '') =>
    (cmd, args) => {
      executed.push([cmd, ...args].join(' '));
      if (cmd === 'git' && args[0] === 'status') return { status: 0, stdout: dirty, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}')
        return { status: 0, stdout: `${tree}\n`, stderr: '' };
      if (cmd === 'jq') return { status: 0, stdout: 'jq-1.7.1\n', stderr: '' };
      if (cmd === 'npm' && args[0] === '--version')
        return { status: 0, stdout: '11.9.0\n', stderr: '' };
      return { status: 0, stdout: 'ok\n', stderr: '' };
    };

  // Identical clean tree hits stamp without running npm test.
  const logs = [];
  const hitCode = runCiLocal({
    profile: 'prepush',
    run: makeStubRun(treeA),
    log: (m) => logs.push(m),
    remotePre: null,
  });
  assert.equal(hitCode, 0);
  assert.ok(logs.some((l) => l.includes(`verified clean tree ${treeA} via stamp`)));
  assert.equal(executed.includes('npm test'), false);

  // Dirty worktree is rejected even when tree SHA matches stamp.
  const dirtyLogs = [];
  const dirtyCode = runCiLocal({
    profile: 'prepush',
    run: makeStubRun(treeA, ' M README.md\n'),
    log: (m) => dirtyLogs.push(m),
    remotePre: null,
  });
  assert.equal(dirtyCode, 1);
  assert.ok(dirtyLogs.some((l) => l.includes('worktree/dirty')));

  // Different tree SHA invalidates stamp and runs full suite, updating stamp.
  executed.length = 0;
  const missCode = runCiLocal({
    profile: 'prepush',
    run: makeStubRun(treeB),
    log: () => {},
    remotePre: null,
  });
  assert.equal(missCode, 0);
  assert.equal(executed.includes('npm test'), true);
  assert.equal(readTreeStamp(gitDir)?.tree, treeB);
});
