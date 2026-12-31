import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LINTER = path.join(REPO_ROOT, 'scripts/lint-workflow-policy.py');
const KIT_LINTER = path.join(REPO_ROOT, 'scripts/lint_workflow_policy.py');

function runLinter(workflowsDir) {
  const res = spawnSync('python3', [LINTER, '--workflows-dir', workflowsDir, '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    payload: JSON.parse(res.stdout),
  };
}

test('repo workflows pass scripts/lint-workflow-policy.py', () => {
  const res = spawnSync('python3', [LINTER, '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.findings, []);
});

test('workflow policy linter flags toJSON(secrets) and bare secrets bindings in job env', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'commander-wf-secrets-'));
  try {
    writeFileSync(
      path.join(tmp, 'whole-secrets.yml'),
      [
        'name: whole-secrets',
        'on: workflow_dispatch',
        'jobs:',
        '  block-env:',
        '    runs-on: ubuntu-latest',
        '    env:',
        '      ALL_JSON: ${{ toJSON(secrets) }}',
        '      RAW_SECRETS: ${{ secrets }}',
        '      SAFE_PATH: /var/run/secrets',
        '      SAFE_VAR: ${{ vars.secrets }}',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        '  inline-env:',
        '    runs-on: ubuntu-latest',
        '    env: { FOO: bar, INLINE_ALL: ${{ toJSON(secrets) }} }',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        '',
      ].join('\n')
    );

    const { status, payload } = runLinter(tmp);
    assert.equal(status, 1);
    assert.equal(payload.findings.length, 3);
    const messages = payload.findings.map((f) => f.message);
    assert.ok(messages.some((m) => m.includes('`ALL_JSON`')));
    assert.ok(messages.some((m) => m.includes('`RAW_SECRETS`')));
    assert.ok(messages.some((m) => m.includes('`INLINE_ALL`')));
    assert.ok(!messages.some((m) => m.includes('`SAFE_PATH`')));
    assert.ok(!messages.some((m) => m.includes('`SAFE_VAR`')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('workflow policy linter strips comments after plain-text apostrophes', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'commander-wf-apostrophe-'));
  try {
    writeFileSync(
      path.join(tmp, 'apostrophe-comment.yml'),
      [
        'name: apostrophe-comment',
        'on: workflow_dispatch',
        'jobs:',
        '  notify:',
        '    runs-on: ubuntu-latest',
        '    env:',
        '      API_TOKEN: ${{ secrets.API_TOKEN }}',
        '    steps:',
        "      - name: Don't trigger test detection # pytest",
        "        run: echo Don't match # uses: actions/checkout@v4",
        '',
      ].join('\n')
    );

    const { status, payload } = runLinter(tmp);
    assert.equal(status, 0, JSON.stringify(payload.findings));
    assert.deepEqual(payload.findings, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('workflow policy linter detects actions/checkout case-insensitively', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'commander-wf-checkout-case-'));
  try {
    writeFileSync(
      path.join(tmp, 'mixed-case-checkout.yml'),
      [
        'name: mixed-case-checkout',
        'on: workflow_dispatch',
        'jobs:',
        '  build:',
        '    runs-on: ubuntu-latest',
        '    env:',
        '      API_TOKEN: ${{ secrets.API_TOKEN }}',
        '    steps:',
        '      - uses: Actions/Checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        '      - run: echo ok',
        '',
      ].join('\n')
    );

    const { status, payload } = runLinter(tmp);
    assert.equal(status, 1);
    assert.equal(payload.findings.length, 1);
    assert.equal(payload.findings[0].rule, 'no-job-level-secrets-with-checkout-or-test');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('workflow policy linter flags quoted continue-on-error keys on security gates', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'commander-wf-quoted-coe-'));
  try {
    writeFileSync(
      path.join(tmp, 'codeql.yml'),
      [
        'name: codeql',
        'on: push',
        'jobs:',
        '  analyze:',
        '    runs-on: ubuntu-latest',
        "    'continue-on-error': true",
        '    steps:',
        '      - run: echo scan',
        '        "continue-on-error": ${{ github.event_name == \'pull_request\' }}',
        '      - run: echo strict',
        "        'continue-on-error': false",
        '',
      ].join('\n')
    );

    const { status, payload } = runLinter(tmp);
    assert.equal(status, 1);
    assert.equal(payload.findings.length, 2);
    assert.ok(payload.findings.every((f) => f.rule === 'no-continue-on-error-security-gate'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('workflow policy linter handles doubled apostrophes, quotes after =, and quoted secrets literals', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'commander-wf-quote-edge-'));
  try {
    writeFileSync(
      path.join(tmp, 'doubled-apostrophe.yml'),
      [
        'name: doubled-apostrophe',
        'on: workflow_dispatch',
        'jobs:',
        '  notify:',
        '    runs-on: ubuntu-latest',
        '    env:',
        '      API_TOKEN: ${{ secrets.API_TOKEN }}',
        '    steps:',
        "      - name: 'Don''t trigger test detection' # pytest",
        "      - run: 'it''s safe # not a comment' && echo ok",
        '',
      ].join('\n')
    );
    writeFileSync(
      path.join(tmp, 'equals-quote-and-literal.yml'),
      [
        'name: equals-quote-and-literal',
        'on: workflow_dispatch',
        'jobs:',
        '  doubled-quote-hidden-test:',
        '    runs-on: ubuntu-latest',
        '    env:',
        '      API_TOKEN: ${{ secrets.API_TOKEN }}',
        '    steps:',
        "      - run: 'it''s # not a comment' && pytest",
        '  hidden-test:',
        '    runs-on: ubuntu-latest',
        '    env:',
        '      API_TOKEN: ${{ secrets.API_TOKEN }}',
        '    steps:',
        "      - run: X='1 #' && pytest",
        '  literal-secrets:',
        '    runs-on: ubuntu-latest',
        '    env:',
        "      SAFE_LIT: ${{ 'secrets' }}",
        "      SAFE_PROP_LIT: ${{ 'secrets.API_TOKEN' }}",
        "      SAFE_ESCAPED_LIT: ${{ 'it''s secrets' }}",
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        '',
      ].join('\n')
    );

    const { status, payload } = runLinter(tmp);
    assert.equal(status, 1);
    assert.equal(payload.findings.length, 2, JSON.stringify(payload.findings));
    const jobs = payload.findings.map((f) => f.job).sort();
    assert.deepEqual(jobs, ['doubled-quote-hidden-test', 'hidden-test']);
    assert.ok(payload.findings.every((f) => f.rule === 'no-job-level-secrets-with-checkout-or-test'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('chefgroep-commander workflows pass static workflow policy linter', () => {
  const res = spawnSync('python3', [KIT_LINTER, '--check', '--json'], {
    cwd: REPO_ROOT,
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

  const enforcing = spawnSync('python3', [KIT_LINTER, '--workflows-dir', tmp, '--check', '--json'], {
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

  const reportOnly = spawnSync('python3', [KIT_LINTER, '--workflows-dir', tmp, '--report-only'], {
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

  const worktreeRes = spawnSync('python3', [KIT_LINTER, '--workflows-dir', wfDir, '--check', '--json'], {
    cwd: dir,
    env,
    encoding: 'utf8',
  });
  assert.equal(worktreeRes.status, 0, worktreeRes.stderr || worktreeRes.stdout);

  const stagedRes = spawnSync(
    'python3',
    [KIT_LINTER, '--workflows-dir', wfDir, '--staged', '--check', '--json'],
    { cwd: dir, env, encoding: 'utf8' }
  );
  assert.equal(stagedRes.status, 1, stagedRes.stderr || stagedRes.stdout);
  const parsed = JSON.parse(stagedRes.stdout);
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0].rule, 'no-continue-on-error-security-gate');
});
