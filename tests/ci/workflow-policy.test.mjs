import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LINTER = path.join(REPO_ROOT, 'scripts/lint-workflow-policy.py');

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
