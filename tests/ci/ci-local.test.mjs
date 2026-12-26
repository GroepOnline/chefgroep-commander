import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PINNED_VERSIONS,
  buildChecks,
  checkCleanWorktree,
  parseArgs,
  parseToolVersion,
  preflightTools,
  pushedRemoteSha,
  readTreeStamp,
  runCiLocal,
  writeTreeStamp,
} from '../../scripts/ci-local.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function stubToolVersion(cmd) {
  if (cmd === 'jq') return { status: 0, stdout: 'jq-1.7.1\n', stderr: '' };
  if (cmd === 'actionlint')
    return { status: 0, stdout: `${PINNED_VERSIONS.actionlint}\ninstalled by test\n`, stderr: '' };
  if (cmd === 'gitleaks') return { status: 0, stdout: `${PINNED_VERSIONS.gitleaks}\n`, stderr: '' };
  if (cmd === 'zizmor')
    return { status: 0, stdout: `zizmor ${PINNED_VERSIONS.zizmor}\n`, stderr: '' };
  if (cmd === 'cargo-audit')
    return { status: 0, stdout: `cargo-audit ${PINNED_VERSIONS.cargoAudit}\n`, stderr: '' };
  if (cmd === 'shellcheck') return { status: 0, stdout: 'version: 0.9.0\n', stderr: '' };
  return { status: 0, stdout: 'ok\n', stderr: '' };
}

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
  assert.ok(
    missingAll.some(
      (p) =>
        p.startsWith('env/cargo-audit:') &&
        p.includes('scripts/ci/install-ci-tool.sh cargo-audit')
    )
  );

  const ok = preflightTools('prepush', {
    nodeVersion: '22.23.2',
    run: (cmd) => stubToolVersion(cmd),
  });
  assert.deepEqual(ok, []);
});

test('ci-local preflightTools rejects mismatched actionlint, gitleaks, and zizmor versions', () => {
  assert.equal(parseToolVersion('actionlint', '1.7.11\nextra\n'), '1.7.11');
  assert.equal(parseToolVersion('gitleaks', 'v8.24.2\n'), '8.24.2');
  assert.equal(parseToolVersion('zizmor', 'zizmor 0.10.0\n'), '0.10.0');
  assert.equal(parseToolVersion('cargo-audit', 'cargo-audit 0.23.0\n'), '0.23.0');

  // Reject trailing prerelease, build metadata, or extra version segments.
  for (const bad of ['1.7.11-rc1', '1.7.11+custom', 'v1.7.11-beta.1', '1.7.11.1']) {
    assert.equal(
      parseToolVersion('actionlint', `${bad}\n`),
      null,
      `actionlint must reject suffixed version "${bad}"`
    );
  }
  for (const bad of ['8.24.2-rc1', 'v8.24.2+custom', 'gitleaks version 8.24.2-dirty']) {
    assert.equal(
      parseToolVersion('gitleaks', `${bad}\n`),
      null,
      `gitleaks must reject suffixed version "${bad}"`
    );
  }
  for (const bad of ['zizmor 0.10.0-rc1', 'zizmor 0.10.0+custom', 'zizmor v0.10.0-alpha.1']) {
    assert.equal(
      parseToolVersion('zizmor', `${bad}\n`),
      null,
      `zizmor must reject suffixed version "${bad}"`
    );
  }

  const suffixedVersions = preflightTools('prepush', {
    nodeVersion: '22.23.2',
    run: (cmd) => {
      if (cmd === 'actionlint')
        return { status: 0, stdout: `${PINNED_VERSIONS.actionlint}-rc1\n`, stderr: '' };
      if (cmd === 'gitleaks')
        return { status: 0, stdout: `${PINNED_VERSIONS.gitleaks}+custom\n`, stderr: '' };
      if (cmd === 'zizmor')
        return { status: 0, stdout: `zizmor ${PINNED_VERSIONS.zizmor}-rc1\n`, stderr: '' };
      return stubToolVersion(cmd);
    },
  });
  assert.ok(
    suffixedVersions.some((p) => p.startsWith('env/actionlint:')),
    `expected actionlint prerelease rejection, got: ${suffixedVersions.join('; ')}`
  );
  assert.ok(
    suffixedVersions.some((p) => p.startsWith('env/gitleaks:')),
    `expected gitleaks build-metadata rejection, got: ${suffixedVersions.join('; ')}`
  );
  assert.ok(
    suffixedVersions.some((p) => p.startsWith('env/zizmor:')),
    `expected zizmor prerelease rejection, got: ${suffixedVersions.join('; ')}`
  );

  const wrongVersions = preflightTools('prepush', {
    nodeVersion: '22.23.2',
    run: (cmd) => {
      if (cmd === 'actionlint') return { status: 0, stdout: '1.7.10\n', stderr: '' };
      if (cmd === 'gitleaks') return { status: 0, stdout: '8.23.0\n', stderr: '' };
      if (cmd === 'zizmor') return { status: 0, stdout: 'zizmor 0.9.0\n', stderr: '' };
      return stubToolVersion(cmd);
    },
  });
  assert.ok(
    wrongVersions.some((p) => p.startsWith('env/actionlint:') && p.includes('found 1.7.10')),
    `expected actionlint mismatch error, got: ${wrongVersions.join('; ')}`
  );
  assert.ok(
    wrongVersions.some((p) => p.startsWith('env/gitleaks:') && p.includes('found 8.23.0')),
    `expected gitleaks mismatch error, got: ${wrongVersions.join('; ')}`
  );
  assert.ok(
    wrongVersions.some((p) => p.startsWith('env/zizmor:') && p.includes('found 0.9.0')),
    `expected zizmor mismatch error, got: ${wrongVersions.join('; ')}`
  );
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
    'quality/verify-gate',
    'quality/wrangler-hardening',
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
    'security/npm-audit-chatgpt-sites',
    'security/cargo-audit',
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
    (tree, dirty = '', head = headA) =>
    (cmd, args) => {
      executed.push([cmd, ...args].join(' '));
      if (cmd === 'git' && args[0] === 'status') return { status: 0, stdout: dirty, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD')
        return { status: 0, stdout: `${head}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}')
        return { status: 0, stdout: `${tree}\n`, stderr: '' };
      if (cmd === 'npm' && args[0] === '--version')
        return { status: 0, stdout: `${PINNED_VERSIONS.auditNpm}\n`, stderr: '' };
      return stubToolVersion(cmd);
    };

  // Identical clean tree + matching HEAD hits stamp without running npm test.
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

  // Same tree SHA with different HEAD must NOT reuse stamp (history-dependent checks must run).
  executed.length = 0;
  const headB = 'd'.repeat(40);
  const diffHeadCode = runCiLocal({
    profile: 'prepush',
    run: makeStubRun(treeA, '', headB),
    log: () => {
      /* empty */
    },
    remotePre: null,
  });
  assert.equal(diffHeadCode, 0);
  assert.equal(executed.includes('npm test'), true);
  assert.ok(
    executed.some((c) => c.includes('scripts/ci/release-tag-ownership.mjs')),
    'same-tree commit with different HEAD must run history-dependent checks'
  );
  assert.equal(readTreeStamp(gitDir)?.head, headB);

  // Reset stamp to (treeA, headA) for dirty and treeB checks.
  writeTreeStamp(gitDir, { tree: treeA, head: headA, profile: 'prepush' });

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
    log: () => {
      /* empty */
    },
    remotePre: null,
  });
  assert.equal(missCode, 0);
  assert.equal(executed.includes('npm test'), true);
  assert.equal(readTreeStamp(gitDir)?.tree, treeB);

  // --no-stamp must neither reuse nor write the stamp.
  const treeC = 'e'.repeat(40);
  const headC = 'f'.repeat(40);
  executed.length = 0;
  const noStampCode = runCiLocal({
    profile: 'prepush',
    argv: ['--no-stamp'],
    run: makeStubRun(treeC, '', headC),
    log: () => {
      /* empty */
    },
    remotePre: null,
  });
  assert.equal(noStampCode, 0);
  assert.equal(executed.includes('npm test'), true);
  assert.equal(
    readTreeStamp(gitDir)?.tree,
    treeB,
    '--no-stamp must not overwrite or create a new stamp'
  );
});

test('ci-local filters COMMANDER_* credentials from all gate subprocesses', (t) => {
  const gitDir = mkdtempSync(path.join(os.tmpdir(), 'commander-ci-env-'));
  t.after(() => rmSync(gitDir, { recursive: true, force: true }));

  const seenEnvs = [];
  const headA = '1'.repeat(40);
  const treeA = '2'.repeat(40);

  const code = runCiLocal({
    profile: 'prepush',
    argv: ['--no-stamp'],
    env: {
      ...process.env,
      COMMANDER_MCP_TOKEN: 'super-secret-token',
      COMMANDER_DAEMON_SECRET: 'another-secret',
    },
    run: (cmd, args, opts = {}) => {
      seenEnvs.push({ cmd: [cmd, ...args].join(' '), env: opts.env });
      if (cmd === 'git' && args[0] === 'status') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}')
        return { status: 0, stdout: `${treeA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{commit}')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'merge-base')
        return { status: 0, stdout: `${'3'.repeat(40)}\n`, stderr: '' };
      if (cmd === 'npm' && args[0] === '--version')
        return { status: 0, stdout: `${PINNED_VERSIONS.auditNpm}\n`, stderr: '' };
      return stubToolVersion(cmd);
    },
    log: () => {
      /* empty */
    },
    remotePre: null,
  });

  assert.equal(code, 0);
  assert.ok(seenEnvs.length > 5, 'expected gate subprocesses to run');
  for (const entry of seenEnvs) {
    assert.ok(entry.env, `subprocess "${entry.cmd}" must receive explicit sanitized env`);
    assert.equal(
      entry.env.COMMANDER_MCP_TOKEN,
      undefined,
      `COMMANDER_MCP_TOKEN leaked into "${entry.cmd}"`
    );
    assert.equal(
      entry.env.COMMANDER_DAEMON_SECRET,
      undefined,
      `COMMANDER_DAEMON_SECRET leaked into "${entry.cmd}"`
    );
    assert.equal(entry.env.COMMANDER_TEST_ISOLATED, '1');
  }
});

test('ci-local does not block on open non-TTY stdin outside pre-push hook mode', async () => {
  let readCalled = false;
  assert.deepEqual(
    pushedRemoteSha({
      profile: 'quality',
      env: { CI_LOCAL_HOOK: 'pre-push' },
      isTTY: false,
      readStdin: () => {
        readCalled = true;
        return '';
      },
    }),
    []
  );
  assert.deepEqual(
    pushedRemoteSha({
      profile: 'prepush',
      env: {},
      isTTY: false,
      readStdin: () => {
        readCalled = true;
        return '';
      },
    }),
    []
  );
  assert.equal(readCalled, false, 'stdin must not be read outside pre-push hook mode');

  const sha = 'a'.repeat(40);
  assert.deepEqual(
    pushedRemoteSha({
      profile: 'prepush',
      env: { CI_LOCAL_HOOK: 'pre-push' },
      isTTY: false,
      readStdin: () => `refs/heads/main ${sha} refs/heads/main ${sha}\n`,
    }),
    [sha]
  );

  // Verify real subprocess with an open, never-closed non-TTY stdin pipe exits promptly.
  const child = spawn(process.execPath, ['scripts/ci-local.mjs', '--profile', 'quality'], {
    cwd: REPO_ROOT,
    env: { PATH: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('ci-local hung waiting on open non-TTY stdin pipe'));
    }, 5000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  assert.equal(exitCode, 1, 'should fail closed on missing tools without hanging on stdin');
});

test('ci-local validates merge-integrity for every pushed ref in multi-ref pushes', (t) => {
  const zero = '0'.repeat(40);
  const sha1 = 'a'.repeat(40);
  const sha2 = 'b'.repeat(40);
  const localSha = 'c'.repeat(40);

  const multiStdin = [
    '',
    `refs/heads/new-branch ${localSha} refs/heads/new-branch ${zero}`,
    `refs/heads/feat-a ${localSha} refs/heads/feat-a ${sha1}`,
    '   ',
    `refs/heads/feat-b ${localSha} refs/heads/feat-b ${sha2}`,
    `refs/heads/feat-a-dup ${localSha} refs/heads/feat-a-dup ${sha1}`,
  ].join('\n');

  assert.deepEqual(
    pushedRemoteSha({
      profile: 'prepush',
      env: { CI_LOCAL_HOOK: 'pre-push' },
      isTTY: false,
      readStdin: () => multiStdin,
    }),
    [sha1, sha2]
  );

  const checks = buildChecks('prepush', {
    remotePre: [sha1, sha2],
    workflows: ['.github/workflows/ci.yml'],
    shellScripts: ['scripts/ci/install-ci-tool.sh'],
  });
  const mergeChecks = checks.filter((c) => c.cls === 'quality/merge-integrity');
  assert.deepEqual(
    mergeChecks.map((c) => c.cmd),
    [
      ['node', 'scripts/check-merge-integrity.mjs', '--pre', sha1],
      ['node', 'scripts/check-merge-integrity.mjs', '--pre', sha2],
    ]
  );

  // Stamped tree must still validate every pushed ref and fail if a later ref fails.
  const gitDir = mkdtempSync(path.join(os.tmpdir(), 'commander-ci-multiref-'));
  t.after(() => rmSync(gitDir, { recursive: true, force: true }));
  const treeA = '1'.repeat(40);
  const headA = '2'.repeat(40);
  writeTreeStamp(gitDir, { tree: treeA, head: headA, profile: 'prepush' });

  const checkedPres = [];
  const stampedFailCode = runCiLocal({
    profile: 'prepush',
    remotePre: [sha1, sha2],
    run: (cmd, args) => {
      if (cmd === 'git' && args[0] === 'status') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}')
        return { status: 0, stdout: `${treeA}\n`, stderr: '' };
      if (cmd === 'node' && args[0] === 'scripts/check-merge-integrity.mjs') {
        checkedPres.push(args[2]);
        return { status: args[2] === sha2 ? 1 : 0, stdout: '', stderr: '' };
      }
      return stubToolVersion(cmd);
    },
    log: () => {
      /* empty */
    },
  });
  assert.equal(stampedFailCode, 1, 'stamped tree must fail when a second pushed ref fails');
  assert.deepEqual(checkedPres, [sha1, sha2]);
});
