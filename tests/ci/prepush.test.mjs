import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  buildChecks,
  changedFiles,
  focusedTests,
  jqRequired,
  jqSatisfies,
  main,
  mergeBase,
  nodeSatisfies,
  parseJqVersion,
  parsePushLine,
  parsePushStdin,
  testEnv,
} from '../../scripts/prepush.mjs';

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
  assert.deepEqual(focusedTests(['scripts/local-verify.mjs', '.githooks/pre-push'], exists, list), [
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
  assert.equal(
    focusedTests(['docs/WORKSPACE.md'], exists, list),
    null,
    'docs/WORKSPACE.md must widen to run scripts/workspace-contract.test.cjs'
  );
  assert.equal(focusedTests(['docs/audit/notes.md', 'docs/WORKSPACE.md'], exists, list), null);
});

test('buildChecks includes repo-hygiene and check:convergence gates', () => {
  const checks = buildChecks({ base: 'deadbeef', remotePre: null, tests: [] });
  assert.ok(
    checks.some(
      (c) =>
        c.cls === 'quality/repo-hygiene' &&
        c.cmd.join(' ') === 'node scripts/ci/check-repo-hygiene.mjs'
    )
  );
  assert.ok(
    checks.some(
      (c) =>
        c.cls === 'quality/convergence' && c.cmd.join(' ') === 'npm run --silent check:convergence'
    )
  );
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
  const seen = [];
  const ok = (args) => {
    seen.push(args);
    return args[0] === 'merge-base'
      ? { status: 0, stdout: 'abc123\n' }
      : { status: 0, stdout: 'a.mjs\n' };
  };
  assert.deepEqual(changedFiles(ok), ['a.mjs']);
  assert.deepEqual(seen[1], ['diff', '--name-only', '--cached', 'abc123']);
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

test('parsePushLine only accepts a real remote pre-image (SHA-1 and SHA-256)', () => {
  const sha = 'a'.repeat(40);
  const zero = '0'.repeat(40);
  const sha256 = 'f'.repeat(64);
  const zero256 = '0'.repeat(64);
  assert.equal(parsePushLine(`refs/heads/x ${sha} refs/heads/x ${sha}`), sha);
  assert.equal(parsePushLine(`refs/heads/x ${sha} refs/heads/x ${zero}`), null);
  assert.equal(parsePushLine(`refs/heads/x ${sha256} refs/heads/x ${sha256}`), sha256);
  assert.equal(parsePushLine(`refs/heads/x ${sha256} refs/heads/x ${zero256}`), null);
  assert.equal(parsePushLine(''), null);
  assert.equal(parsePushLine('not a push line'), null);
});

test('mergeBase resolves origin/main or main and returns null when unresolvable', () => {
  const fails = () => ({ status: 1, stdout: '' });
  assert.equal(mergeBase(fails), null);
  const okMain = (args) =>
    args[2] === 'main' ? { status: 0, stdout: 'deadbeef\n' } : { status: 1, stdout: '' };
  assert.equal(mergeBase(okMain), 'deadbeef');
});

test('buildChecks mirrors CI pr-policy, quality, security and test merge-gate classes', () => {
  const base = '1'.repeat(40);
  const checks = buildChecks({ base, remotePre: null, tests: null });
  const classes = checks.map((c) => c.cls);
  for (const required of [
    'quality/merge-integrity',
    'pr-policy/tests',
    'quality/agent-graph',
    'quality/version-sync',
    'quality/lint',
    'quality/typecheck',
    'quality/convergence',
    'quality/repo-hygiene',
    'ci/codeql-upload-gate',
    'readiness/version-tag-ownership',
    'quality/patch-hygiene',
    'security/branch-secrets',
    'node-tests',
  ]) {
    assert.ok(classes.includes(required), `missing CI parity class: ${required}`);
  }
  const patchCheck = checks.find((c) => c.cls === 'quality/patch-hygiene');
  assert.deepEqual(patchCheck.cmd, ['git', 'diff', '--check', base, 'HEAD']);
  const secretCheck = checks.find((c) => c.cls === 'security/branch-secrets');
  assert.deepEqual(secretCheck.cmd, [
    'node',
    'scripts/ci/check-staged-secrets.mjs',
    '--range',
    `${base}..HEAD`,
  ]);
});

test('prepush fails closed when mergeBase returns null', () => {
  assert.throws(() => buildChecks({ base: null, remotePre: null, tests: null }), /merge-base/i);

  const recorded = [];
  const fails = () => ({ status: 1, stdout: '' });
  const exitCode = main([], {
    gitFn: fails,
    recordFn: (entries) => recorded.push(...entries),
    pushText: '',
  });
  assert.equal(exitCode, 1);
  assert.ok(
    recorded.some((entry) => entry.class === 'env/base-ref'),
    `expected env/base-ref failure to be recorded, got ${JSON.stringify(recorded)}`
  );
});

test('parsePushStdin extracts paired local/remote SHAs for SHA-1 and SHA-256', () => {
  const localA = 'a'.repeat(40);
  const localB = 'b'.repeat(40);
  const remoteA = 'c'.repeat(40);
  const zero = '0'.repeat(40);
  const parsed = parsePushStdin(
    [
      `refs/heads/other ${localA} refs/heads/main ${remoteA}`,
      `refs/heads/new-branch ${localB} refs/heads/new-branch ${zero}`,
      `(delete) ${zero} refs/heads/stale ${remoteA}`,
    ].join('\n')
  );
  assert.deepEqual(parsed, {
    targets: [
      { localSha: localA, remotePre: remoteA },
      { localSha: localB, remotePre: null },
    ],
    localTargets: [localA, localB],
    remotePre: remoteA,
  });
  assert.deepEqual(parsePushStdin(''), { targets: [], localTargets: [], remotePre: null });

  const local256 = '1'.repeat(64);
  const remote256 = '2'.repeat(64);
  const zero256 = '0'.repeat(64);
  const parsed256 = parsePushStdin(
    [
      `refs/heads/sha256-a ${local256} refs/heads/sha256-a ${remote256}`,
      `refs/heads/sha256-new ${local256} refs/heads/sha256-new ${zero256}`,
    ].join('\n')
  );
  assert.deepEqual(parsed256, {
    targets: [
      { localSha: local256, remotePre: remote256 },
      { localSha: local256, remotePre: null },
    ],
    localTargets: [local256, local256],
    remotePre: remote256,
  });
});

test('prepush scans pushed non-HEAD commits instead of hardcoding HEAD', () => {
  const baseSha = '1'.repeat(40);
  const otherSha = '2'.repeat(40);
  const remoteSha = '3'.repeat(40);

  const checks = buildChecks({ base: baseSha, target: otherSha, remotePre: remoteSha, tests: [] });
  assert.deepEqual(checks.find((c) => c.cls === 'quality/patch-hygiene').cmd, [
    'git',
    'diff',
    '--check',
    baseSha,
    otherSha,
  ]);
  assert.deepEqual(checks.find((c) => c.cls === 'security/branch-secrets').cmd, [
    'node',
    'scripts/ci/check-staged-secrets.mjs',
    '--range',
    `${baseSha}..${otherSha}`,
  ]);

  const gitCalls = [];
  const ranCmds = [];
  const gitStub = (args) => {
    gitCalls.push(args);
    if (args[0] === 'merge-base' && args[1] === otherSha && args[2] === 'origin/main') {
      return { status: 0, stdout: `${baseSha}\n` };
    }
    if (
      args[0] === 'diff' &&
      args[1] === '--name-only' &&
      args[2] === baseSha &&
      args[3] === otherSha
    ) {
      return { status: 0, stdout: 'README.md\n' };
    }
    return { status: 1, stdout: '' };
  };
  const runStub = (cmd, args) => {
    ranCmds.push([cmd, ...args]);
    return { status: 0 };
  };

  const exitCode = main([], {
    gitFn: gitStub,
    recordFn: () => undefined,
    pushText: `refs/heads/other ${otherSha} refs/heads/main ${remoteSha}\n`,
    runFn: runStub,
  });
  assert.equal(exitCode, 0);
  assert.equal(
    gitCalls.filter((args) => args[0] === 'merge-base').length,
    1,
    'mergeBase should be computed once per pushed target'
  );
  assert.ok(
    ranCmds.some(
      (cmd) =>
        cmd[0] === 'node' &&
        cmd[1] === 'scripts/check-merge-integrity.mjs' &&
        cmd[2] === '--head' &&
        cmd[3] === otherSha &&
        cmd[4] === '--pre' &&
        cmd[5] === remoteSha
    ),
    'merge-integrity must check the pushed non-HEAD commit against its matching remote pre-image'
  );
  assert.ok(
    ranCmds.some(
      (cmd) =>
        cmd[0] === 'git' &&
        cmd[1] === 'diff' &&
        cmd[2] === '--check' &&
        cmd[3] === baseSha &&
        cmd[4] === otherSha
    ),
    'patch-hygiene must diff base..pushedSha'
  );
  assert.ok(
    ranCmds.some(
      (cmd) =>
        cmd[0] === 'node' &&
        cmd[1] === 'scripts/ci/check-staged-secrets.mjs' &&
        cmd[2] === '--range' &&
        cmd[3] === `${baseSha}..${otherSha}`
    ),
    'branch-secrets must scan base..pushedSha'
  );

  // Pushing multiple branches checks merge-integrity for each target with its own remotePre.
  const secondSha = '4'.repeat(40);
  const secondRemote = '5'.repeat(40);
  const zeroSha = '0'.repeat(40);
  const thirdSha = '6'.repeat(40);
  ranCmds.length = 0;
  const multiGitStub = (args) => {
    if (args[0] === 'merge-base' && args[2] === 'origin/main') {
      return { status: 0, stdout: `${baseSha}\n` };
    }
    if (args[0] === 'diff' && args[1] === '--name-only') {
      return { status: 0, stdout: 'README.md\n' };
    }
    return { status: 1, stdout: '' };
  };
  const multiExit = main([], {
    gitFn: multiGitStub,
    recordFn: () => undefined,
    pushText: [
      `refs/heads/other ${otherSha} refs/heads/other ${remoteSha}`,
      `refs/heads/second ${secondSha} refs/heads/second ${secondRemote}`,
      `refs/heads/fresh ${thirdSha} refs/heads/fresh ${zeroSha}`,
    ].join('\n'),
    runFn: runStub,
  });
  assert.equal(multiExit, 0);
  const mergeChecks = ranCmds.filter((cmd) => cmd[1] === 'scripts/check-merge-integrity.mjs');
  assert.deepEqual(mergeChecks, [
    ['node', 'scripts/check-merge-integrity.mjs', '--head', otherSha, '--pre', remoteSha],
    ['node', 'scripts/check-merge-integrity.mjs', '--head', secondSha, '--pre', secondRemote],
    ['node', 'scripts/check-merge-integrity.mjs', '--head', thirdSha],
  ]);

  // A standalone new-branch push (all-zero remote SHA) still runs quality/merge-integrity.
  const newBranchChecks = buildChecks({
    base: baseSha,
    target: thirdSha,
    remotePre: null,
    tests: [],
  });
  assert.deepEqual(newBranchChecks.find((c) => c.cls === 'quality/merge-integrity')?.cmd, [
    'node',
    'scripts/check-merge-integrity.mjs',
    '--head',
    thirdSha,
  ]);

  // Also supports explicit --target <sha> CLI argument.
  ranCmds.length = 0;
  const cliExit = main(['--target', otherSha], {
    gitFn: gitStub,
    recordFn: () => undefined,
    pushText: '',
    runFn: runStub,
  });
  assert.equal(cliExit, 0);
  assert.ok(
    ranCmds.some(
      (cmd) =>
        cmd[0] === 'node' &&
        cmd[1] === 'scripts/ci/check-staged-secrets.mjs' &&
        cmd[3] === `${baseSha}..${otherSha}`
    )
  );
});

test('changedFiles passes GIT_INDEX_FILE only when explicit indexFile is provided for HEAD', () => {
  const calls = [];
  const gitStub = (args, env) => {
    calls.push({ args, env });
    return { status: 0, stdout: 'packages/gateway/src/server.mjs\n' };
  };

  assert.deepEqual(changedFiles(gitStub, 'base123', 'HEAD', '/tmp/custom-index'), [
    'packages/gateway/src/server.mjs',
  ]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['diff', '--name-only', '--cached', 'base123']);
  assert.equal(calls[0].env?.GIT_INDEX_FILE, '/tmp/custom-index');

  calls.length = 0;
  assert.deepEqual(changedFiles(gitStub, 'base123', 'deadbeef', '/tmp/custom-index'), [
    'packages/gateway/src/server.mjs',
  ]);
  assert.equal(calls[0].env, undefined, 'non-HEAD commit diffs must not override GIT_INDEX_FILE');
});

test('main forwards --index-file to changedFiles while keeping testEnv isolated from GIT_* vars', () => {
  const baseSha = '1'.repeat(40);
  const diffEnvs = [];
  const ranChecks = [];
  const gitStub = (args, env) => {
    if (args[0] === 'merge-base') return { status: 0, stdout: `${baseSha}\n` };
    if (args[0] === 'diff' && args[1] === '--name-only' && args[2] === '--cached') {
      diffEnvs.push(env ?? null);
      return { status: 0, stdout: 'scripts/prepush.mjs\n' };
    }
    return { status: 1, stdout: '' };
  };
  const runStub = (cmd, args, opts) => {
    ranChecks.push({ cmd, args, env: opts?.env });
    return { status: 0 };
  };

  const prevGitDir = process.env.GIT_DIR;
  const prevWorkTree = process.env.GIT_WORK_TREE;
  const prevIndexFile = process.env.GIT_INDEX_FILE;
  const prevCommitIndex = process.env.CHEF_COMMIT_INDEX_FILE;
  process.env.GIT_DIR = '/tmp/fake-git-dir';
  process.env.GIT_WORK_TREE = '/tmp/fake-work-tree';
  process.env.GIT_INDEX_FILE = '/tmp/fake-index-file';
  process.env.CHEF_COMMIT_INDEX_FILE = '/tmp/env-commit-index';
  try {
    const exitCode = main(['--index-file', '/tmp/cli-commit-index'], {
      gitFn: gitStub,
      recordFn: () => undefined,
      pushText: '',
      runFn: runStub,
    });
    assert.equal(exitCode, 0);
    assert.equal(diffEnvs.length, 1);
    assert.equal(diffEnvs[0]?.GIT_INDEX_FILE, '/tmp/cli-commit-index');

    const nodeTestCheck = ranChecks.find((c) => c.args[0] === 'scripts/local-verify.mjs');
    assert.ok(nodeTestCheck, 'expected focused local-verify run for scripts/prepush.mjs');
    assert.equal(nodeTestCheck.env.GIT_DIR, undefined);
    assert.equal(nodeTestCheck.env.GIT_WORK_TREE, undefined);
    assert.equal(nodeTestCheck.env.GIT_INDEX_FILE, undefined);
    assert.equal(nodeTestCheck.env.CHEF_COMMIT_INDEX_FILE, undefined);
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
    if (prevWorkTree === undefined) delete process.env.GIT_WORK_TREE;
    else process.env.GIT_WORK_TREE = prevWorkTree;
    if (prevIndexFile === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = prevIndexFile;
    if (prevCommitIndex === undefined) delete process.env.CHEF_COMMIT_INDEX_FILE;
    else process.env.CHEF_COMMIT_INDEX_FILE = prevCommitIndex;
  }
});

test('prepush.mjs header comment documents the active .githooks workflow', () => {
  const source = readFileSync(new URL('../../scripts/prepush.mjs', import.meta.url), 'utf8');
  const header = source.split('\n').slice(0, 10).join('\n');
  assert.doesNotMatch(header, /\.husky\/pre-push/);
  assert.match(header, /\.githooks\/pre-commit/);
  assert.match(header, /\.githooks\/pre-push/);
});
