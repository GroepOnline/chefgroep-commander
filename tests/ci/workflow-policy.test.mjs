import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LINTER = path.join(ROOT, 'scripts/lint_workflow_policy.py');

test('chefgroep-commander workflows pass static workflow policy linter', () => {
  const res = spawnSync('python3', [LINTER, '--check', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.findings, []);
});

test('workflow policy linter rejects all hardened bypass vectors including quoted continue-on-error keys', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-wf-policy-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(tmp, 'bypass-secrets.yml'),
    [
      'name: bypass-secrets',
      'on: workflow_dispatch',
      'jobs:',
      '    build:',
      '      runs-on: self-hosted',
      "      env: { FOO: bar, API_TOKEN: ${{ secrets['API_TOKEN'] }} }",
      '      steps:',
      "      - uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'",
      '      - run: echo ok',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(tmp, 'codeql.yml'),
    [
      'name: codeql',
      'on: push',
      'jobs:',
      '    analyze:',
      '      runs-on: self-hosted',
      '      continue-on-error: True',
      '      steps:',
      '      - run: echo scan',
      "        continue-on-error: ${{ github.event_name == 'pull_request' }}",
      "      - 'continue-on-error': true",
      '        run: echo quoted-single',
      '      - "continue-on-error": True',
      '        run: echo quoted-double',
      '      - run: |',
      '          continue-on-error: true',
      "      - name: Owner's audit  # uses: actions/checkout@v4",
      "        'continue-on-error': false",
      '        run: echo strict-quoted',
      '      - run: echo strict',
      '        continue-on-error: False',
      '      - run: echo strict-expr',
      '        continue-on-error: ${{ false }}',
      '',
    ].join('\n')
  );

  const enforcing = spawnSync('python3', [LINTER, '--workflows-dir', tmp, '--check', '--json'], {
    encoding: 'utf8',
  });
  assert.equal(enforcing.status, 1, enforcing.stderr || enforcing.stdout);
  const parsed = JSON.parse(enforcing.stdout);
  const rules = parsed.findings.map((item) => item.rule);
  assert.equal(
    rules.filter((rule) => rule === 'no-job-level-secrets-with-checkout-or-test').length,
    1
  );
  assert.equal(rules.filter((rule) => rule === 'no-continue-on-error-security-gate').length, 4);

  const reportOnly = spawnSync('python3', [LINTER, '--workflows-dir', tmp, '--report-only'], {
    encoding: 'utf8',
  });
  assert.equal(reportOnly.status, 0, reportOnly.stderr);
  assert.match(reportOnly.stderr, /::warning title=Workflow policy violation::/);
});

test('workflow policy linter ignores apostrophe comments and lints staged index blobs over clean worktree files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-wf-staged-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
    delete env[key];
  }
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');

  const wfDir = path.join(dir, '.github/workflows');
  fs.mkdirSync(wfDir, { recursive: true });
  const codeqlPath = path.join(wfDir, 'codeql.yml');
  const cleanWorkflow = [
    'name: codeql',
    'on: push',
    'jobs:',
    '  analyze:',
    '    runs-on: self-hosted',
    '    env:',
    '      TOKEN: ${{ secrets.TOKEN }}',
    '    steps:',
    "      - name: Owner's audit  # uses: actions/checkout@v4",
    '        run: echo ok',
    '',
  ].join('\n');
  const violatingWorkflow = [
    'name: codeql',
    'on: push',
    'jobs:',
    '  analyze:',
    '    runs-on: self-hosted',
    '    "continue-on-error": true',
    '    steps:',
    '      - run: echo scan',
    '',
  ].join('\n');

  fs.writeFileSync(codeqlPath, violatingWorkflow, 'utf8');
  git('add', '.github/workflows/codeql.yml');
  // Replace worktree file with a clean copy while the violating blob stays staged.
  fs.writeFileSync(codeqlPath, cleanWorkflow, 'utf8');

  const worktreeRes = spawnSync('python3', [LINTER, '--workflows-dir', wfDir, '--check', '--json'], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
  assert.equal(worktreeRes.status, 0, worktreeRes.stderr || worktreeRes.stdout);

  const stagedRes = spawnSync(
    'python3',
    [LINTER, '--workflows-dir', wfDir, '--staged', '--check', '--json'],
    { cwd: dir, env, encoding: 'utf8' }
  );
  assert.equal(stagedRes.status, 1, stagedRes.stderr || stagedRes.stdout);
  const parsed = JSON.parse(stagedRes.stdout);
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0].rule, 'no-continue-on-error-security-gate');
});
