import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

test('workflow policy linter rejects all six hardened bypass vectors and honors --report-only', (t) => {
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
  assert.equal(rules.filter((rule) => rule === 'no-continue-on-error-security-gate').length, 2);

  const reportOnly = spawnSync('python3', [LINTER, '--workflows-dir', tmp, '--report-only'], {
    encoding: 'utf8',
  });
  assert.equal(reportOnly.status, 0, reportOnly.stderr);
  assert.match(reportOnly.stderr, /::warning title=Workflow policy violation::/);
});
