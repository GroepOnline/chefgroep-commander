import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PINNED_VERSIONS,
  buildChecks,
  parseArgs,
  parseToolVersion,
  preflightTools,
  pushedRemoteSha,
  runBranchSecrets,
  runCiLocal,
  runStagedGates,
  testEnv,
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
  assert.deepEqual(parseArgs([]), { profile: 'full', remotePre: null, indexFile: null });
  assert.deepEqual(parseArgs(['--profile', 'full']), {
    profile: 'full',
    remotePre: null,
    indexFile: null,
  });
  assert.deepEqual(parseArgs(['--profile', 'quality']), {
    profile: 'quality',
    remotePre: null,
    indexFile: null,
  });
  assert.deepEqual(parseArgs(['--profile=security']), {
    profile: 'security',
    remotePre: null,
    indexFile: null,
  });
  assert.deepEqual(parseArgs(['--profile', 'prepush']), {
    profile: 'prepush',
    remotePre: null,
    indexFile: null,
  });
  assert.deepEqual(parseArgs(['--all']), {
    profile: 'all',
    remotePre: null,
    indexFile: null,
  });
  assert.deepEqual(parseArgs(['--index-file', '/tmp/commit.idx']), {
    profile: 'full',
    remotePre: null,
    indexFile: '/tmp/commit.idx',
  });
  assert.deepEqual(parseArgs(['--index-file=/tmp/commit.idx']), {
    profile: 'full',
    remotePre: null,
    indexFile: '/tmp/commit.idx',
  });
  assert.ok(parseArgs(['--index-file']).error, 'missing --index-file value must fail closed');
  assert.ok(parseArgs(['--index-file=']).error, 'empty --index-file= value must fail closed');
  for (const bad of [
    '--skip',
    '--no-verify',
    '--bypass',
    '--fast',
    '--no-stamp',
    '--profile=unknown',
  ]) {
    const parsed = parseArgs([bad]);
    assert.ok(parsed.error, `${bad} must be rejected fail-closed`);
  }
});

test('ci-local testEnv strips repository-local GIT_* vars and CHEF_COMMIT_INDEX_FILE', () => {
  const isolated = testEnv({
    PATH: '/usr/bin',
    COMMANDER_TOKEN: 'secret',
    GIT_DIR: '/tmp/repo/.git',
    GIT_WORK_TREE: '/tmp/repo',
    GIT_INDEX_FILE: '/tmp/repo/.git/index.lock',
    GIT_COMMON_DIR: '/tmp/repo/.git',
    GIT_OBJECT_DIRECTORY: '/tmp/repo/.git/objects',
    GIT_ALTERNATE_OBJECT_DIRECTORIES: '/tmp/alt',
    GIT_PREFIX: 'sub/',
    GIT_QUARANTINE_PATH: '/tmp/quarantine',
    CHEF_COMMIT_INDEX_FILE: '/tmp/repo/.git/index.tmp',
  });
  assert.equal(isolated.COMMANDER_TOKEN, undefined);
  assert.equal(isolated.GIT_DIR, undefined);
  assert.equal(isolated.GIT_WORK_TREE, undefined);
  assert.equal(isolated.GIT_INDEX_FILE, undefined);
  assert.equal(isolated.GIT_COMMON_DIR, undefined);
  assert.equal(isolated.GIT_OBJECT_DIRECTORY, undefined);
  assert.equal(isolated.GIT_ALTERNATE_OBJECT_DIRECTORIES, undefined);
  assert.equal(isolated.GIT_PREFIX, undefined);
  assert.equal(isolated.GIT_QUARANTINE_PATH, undefined);
  assert.equal(isolated.CHEF_COMMIT_INDEX_FILE, undefined);
  assert.equal(isolated.COMMANDER_TEST_ISOLATED, '1');
});

test('ci-local.sh delegates to ci-local.mjs --profile full and canonical test scripts include ci and browser suites', () => {
  const sh = readFileSync(path.join(REPO_ROOT, 'scripts/ci-local.sh'), 'utf8');
  assert.match(sh, /^ci_local_args=\(--profile full\)\s*$/m);
  assert.match(sh, /^node scripts\/ci-local\.mjs "\$\{ci_local_args\[@\]\}"\s*$/m);
  assert.doesNotMatch(sh, /prepush\.mjs/);
  assert.match(sh, /scripts\/scan_secrets\.py/);
  assert.match(sh, /scripts\/verify_gate\.py self-test/);

  const ciLocalSource = readFileSync(path.join(REPO_ROOT, 'scripts/ci-local.mjs'), 'utf8');
  assert.doesNotMatch(ciLocalSource, /ci-local-stamp\.json/);

  const { scripts } = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  for (const command of ['test', 'test:release']) {
    assert.match(scripts[command], /scripts\/ci\/\*\.test\.mjs/);
  }
  assert.match(scripts.test, /tests\/browser\/\*\.test\.mjs/);
});

test('ci-local preflightTools fails closed on missing tools and directs to install-ci-tool.sh', () => {
  const missingAll = preflightTools('full', {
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
        p.startsWith('env/cargo-audit:') && p.includes('scripts/ci/install-ci-tool.sh cargo-audit')
    )
  );

  const ok = preflightTools('full', {
    nodeVersion: '22.23.2',
    run: (cmd) => stubToolVersion(cmd),
  });
  assert.deepEqual(ok, []);
});

test('ci-local preflightTools rejects mismatched actionlint, gitleaks, and zizmor versions', () => {
  assert.equal(parseToolVersion('actionlint', '1.7.12\nextra\n'), '1.7.12');
  assert.equal(parseToolVersion('gitleaks', 'v8.24.2\n'), '8.24.2');
  assert.equal(parseToolVersion('zizmor', 'zizmor 1.33.1\n'), '1.33.1');
  assert.equal(parseToolVersion('cargo-audit', 'cargo-audit 0.23.0\n'), '0.23.0');

  // Reject trailing prerelease, build metadata, or extra version segments.
  for (const bad of ['1.7.12-rc1', '1.7.12+custom', 'v1.7.12-beta.1', '1.7.12.1']) {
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
  for (const bad of ['zizmor 1.33.1-rc1', 'zizmor 1.33.1+custom', 'zizmor v1.33.1-alpha.1']) {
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

test('ci-local buildChecks keeps full parity between CI profiles and local full gate', () => {
  const opts = {
    workflows: ['.github/workflows/ci.yml'],
    shellScripts: ['scripts/ci/install-ci-tool.sh'],
  };
  const quality = buildChecks('quality', opts);
  const security = buildChecks('security', opts);
  const full = buildChecks('full', opts);

  assert.equal(quality.length, 12, 'quality profile must expose all 12 CI quality checks');
  assert.equal(security.length, 10, 'security profile must expose all 10 CI security checks');

  const qualityClasses = quality.map((c) => c.cls);
  for (const cls of [
    'quality/lint',
    'quality/typecheck',
    'quality/agent-graph-syntax',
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
    'security/workflow-policy',
    'security/staged-gates-verify-hooks',
    'security/staged-gates-scan-ci',
  ]) {
    assert.ok(securityClasses.includes(cls), `security profile missing ${cls}`);
  }

  const fullClasses = full.map((c) => c.cls);
  for (const cls of [
    ...qualityClasses,
    ...securityClasses,
    'security/branch-secrets',
    'node-tests',
  ]) {
    assert.ok(fullClasses.includes(cls), `full profile missing ${cls}`);
  }
  const nodeTestsCheck = full.find((c) => c.cls === 'node-tests');
  assert.deepEqual(nodeTestsCheck.cmd, ['npm', 'test'], 'full profile runs full npm test');
});

test('ci-local runs during pre-commit with staged changes and never writes ci-local-stamp.json', (t) => {
  const gitDir = mkdtempSync(path.join(os.tmpdir(), 'commander-ci-nostamp-'));
  t.after(() => rmSync(gitDir, { recursive: true, force: true }));

  const headA = 'b'.repeat(40);
  const baseA = 'a'.repeat(40);
  const executed = [];
  const logs = [];

  const code = runCiLocal({
    profile: 'full',
    run: (cmd, args) => {
      executed.push([cmd, ...args].join(' '));
      if (cmd === 'git' && args[0] === 'status') {
        return { status: 0, stdout: 'M  scripts/ci-local.mjs\n', stderr: '' };
      }
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{commit}')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'merge-base')
        return { status: 0, stdout: `${baseA}\n`, stderr: '' };
      if (cmd === 'npm' && args[0] === '--version')
        return { status: 0, stdout: `${PINNED_VERSIONS.auditNpm}\n`, stderr: '' };
      return stubToolVersion(cmd);
    },
    log: (m) => logs.push(m),
    remotePre: null,
  });

  assert.equal(code, 0, `expected pre-commit staged run to pass, logs: ${logs.join('\n')}`);
  assert.equal(executed.includes('npm test'), true, 'full gate must execute npm test');
  assert.equal(
    executed.some((c) => c.startsWith('git status')),
    false,
    'ci-local must not block pre-commit on checkCleanWorktree'
  );
  assert.equal(
    existsSync(path.join(gitDir, 'ci-local-stamp.json')),
    false,
    'ci-local must not write .git/ci-local-stamp.json'
  );
});

test('ci-local filters COMMANDER_* credentials from all gate subprocesses', (t) => {
  const gitDir = mkdtempSync(path.join(os.tmpdir(), 'commander-ci-env-'));
  t.after(() => rmSync(gitDir, { recursive: true, force: true }));

  const seenEnvs = [];
  const headA = '1'.repeat(40);

  const code = runCiLocal({
    profile: 'full',
    env: {
      ...process.env,
      COMMANDER_MCP_TOKEN: 'super-secret-token',
      COMMANDER_DAEMON_SECRET: 'another-secret',
    },
    run: (cmd, args, opts = {}) => {
      seenEnvs.push({ cmd: [cmd, ...args].join(' '), env: opts.env });
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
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

  const checks = buildChecks('full', {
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

  // Multi-ref run validates every pushed ref and fails if a later ref fails.
  const gitDir = mkdtempSync(path.join(os.tmpdir(), 'commander-ci-multiref-'));
  t.after(() => rmSync(gitDir, { recursive: true, force: true }));
  const headA = '2'.repeat(40);
  const baseA = '1'.repeat(40);

  const checkedPres = [];
  const multiFailCode = runCiLocal({
    profile: 'full',
    remotePre: [sha1, sha2],
    run: (cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{commit}')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'merge-base')
        return { status: 0, stdout: `${baseA}\n`, stderr: '' };
      if (cmd === 'npm' && args[0] === '--version')
        return { status: 0, stdout: `${PINNED_VERSIONS.auditNpm}\n`, stderr: '' };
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
  assert.equal(multiFailCode, 1, 'multi-ref run must fail when a second pushed ref fails');
  assert.deepEqual(checkedPres, [sha1, sha2]);
});

test('ci-local parseArgs collects every repeated --pre flag and checks each SHA', (t) => {
  const sha1 = 'a'.repeat(40);
  const sha2 = 'b'.repeat(40);
  assert.deepEqual(parseArgs(['--pre', sha1]), {
    profile: 'full',
    remotePre: sha1,
    indexFile: null,
  });
  assert.deepEqual(parseArgs(['--pre', sha1, '--pre', sha2]), {
    profile: 'full',
    remotePre: [sha1, sha2],
    indexFile: null,
  });

  const gitDir = mkdtempSync(path.join(os.tmpdir(), 'commander-ci-multipre-'));
  t.after(() => rmSync(gitDir, { recursive: true, force: true }));
  const headA = '2'.repeat(40);
  const baseA = '1'.repeat(40);

  const checkedPres = [];
  const code = runCiLocal({
    argv: ['--profile', 'full', '--pre', sha1, '--pre', sha2],
    run: (cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--git-dir')
        return { status: 0, stdout: `${gitDir}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{commit}')
        return { status: 0, stdout: `${headA}\n`, stderr: '' };
      if (cmd === 'git' && args[0] === 'merge-base')
        return { status: 0, stdout: `${baseA}\n`, stderr: '' };
      if (cmd === 'npm' && args[0] === '--version')
        return { status: 0, stdout: `${PINNED_VERSIONS.auditNpm}\n`, stderr: '' };
      if (cmd === 'node' && args[0] === 'scripts/check-merge-integrity.mjs') {
        checkedPres.push(args[2]);
        return { status: 0, stdout: '', stderr: '' };
      }
      return stubToolVersion(cmd);
    },
    log: () => {
      /* empty */
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(checkedPres, [sha1, sha2]);
});

test('ci-local security/branch-secrets catches credentials removed in a later commit', (t) => {
  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'commander-branch-secrets-'));
  t.after(() => rmSync(tmpRepo, { recursive: true, force: true }));

  const git = (args) =>
    execFileSync('git', args, {
      cwd: tmpRepo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    }).trim();

  git(['init', '-b', 'main']);
  git(['config', 'gc.auto', '0']);
  git(['config', 'maintenance.auto', 'false']);
  writeFileSync(path.join(tmpRepo, 'README.md'), 'clean\n');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);

  git(['checkout', '-b', 'feat']);
  const syntheticKey = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
  writeFileSync(path.join(tmpRepo, 'config.txt'), `key=${syntheticKey}\n`);
  git(['add', 'config.txt']);
  git(['commit', '-m', 'add credential']);

  writeFileSync(path.join(tmpRepo, 'config.txt'), 'key=redacted\n');
  git(['add', 'config.txt']);
  git(['commit', '-m', 'remove credential']);

  const res = runBranchSecrets({
    cwd: tmpRepo,
    run: (cmd, args, opts) => {
      if (cmd === 'node' && args[0] === 'scripts/ci/check-staged-secrets.mjs') {
        const scriptPath = path.join(REPO_ROOT, 'scripts/ci/check-staged-secrets.mjs');
        try {
          execFileSync(process.execPath, [scriptPath, ...args.slice(1), '--root', tmpRepo], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            stdio: 'pipe',
          });
          return { status: 0, stdout: '', stderr: '' };
        } catch (err) {
          return { status: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
        }
      }
      try {
        const stdout = execFileSync(cmd, args, { ...opts, encoding: 'utf8', stdio: 'pipe' });
        return { status: 0, stdout, stderr: '' };
      } catch (err) {
        return { status: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
      }
    },
    stdio: 'pipe',
  });

  assert.equal(
    res.status,
    1,
    'branch-secrets must reject a credential added in an earlier commit even after removal'
  );
});

test('ci-local runStagedGates scan-ci fails closed when diff range cannot be resolved', () => {
  const invoked = [];
  const failRes = runStagedGates('scan-ci', {
    cwd: REPO_ROOT,
    env: {},
    run: (cmd, args) => {
      invoked.push([cmd, ...args]);
      if (cmd === 'git') {
        return { status: 1, stdout: '', stderr: 'fatal: not a git repository' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    stdio: 'pipe',
  });

  assert.equal(
    failRes.status,
    1,
    'runStagedGates("scan-ci") must fail closed when resolveDiffRange fails'
  );
  assert.match(failRes.detail, /unable to resolve/i);
  assert.equal(
    invoked.some(([cmd]) => cmd === 'tar' || cmd === process.execPath),
    false,
    'runStagedGates("scan-ci") must not extract or invoke CLI when diff range resolution fails'
  );

  const baseSha = 'a'.repeat(40);
  const headSha = 'b'.repeat(40);
  const cliCalls = [];
  const okRes = runStagedGates('scan-ci', {
    cwd: REPO_ROOT,
    env: {},
    run: (cmd, args) => {
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD^{commit}') {
        return { status: 0, stdout: `${headSha}\n`, stderr: '' };
      }
      if (cmd === 'git' && args[0] === 'merge-base') {
        return { status: 0, stdout: `${baseSha}\n`, stderr: '' };
      }
      if (cmd === process.execPath) {
        cliCalls.push(args);
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    stdio: 'pipe',
  });

  assert.equal(okRes.status, 0);
  assert.equal(cliCalls.length, 1);
  assert.deepEqual(cliCalls[0].slice(1), ['scan-ci', '--base', baseSha, '--head', headSha]);
});

test('ci-local runStagedGates verify-hooks runs pinned tarball and fails closed on missing or mismatched tarball', (t) => {
  const okRes = runStagedGates('verify-hooks', {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: 'pipe',
  });
  assert.equal(okRes.status, 0, `expected verify-hooks to succeed on repo: ${okRes.detail}`);

  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'commander-staged-gates-failclosed-'));
  t.after(() => rmSync(tmpRepo, { recursive: true, force: true }));

  const missingRes = runStagedGates('verify-hooks', {
    cwd: tmpRepo,
    env: {},
    stdio: 'pipe',
  });
  assert.equal(missingRes.status, 1);
  assert.match(missingRes.detail, /missing pinned staged-gates tarball/);

  const tarballDir = path.join(tmpRepo, 'tools', 'staged-gates');
  mkdirSync(tarballDir, { recursive: true });
  writeFileSync(path.join(tarballDir, 'groeponline-staged-gates-1.1.0.tgz'), 'corrupted');
  const mismatchRes = runStagedGates('verify-hooks', {
    cwd: tmpRepo,
    env: {},
    stdio: 'pipe',
  });
  assert.equal(mismatchRes.status, 1);
  assert.match(mismatchRes.detail, /tarball SHA-256 mismatch/);
});
