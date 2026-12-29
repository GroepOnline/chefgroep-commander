import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateWorkflow } from '../../scripts/ci/check-codeql-upload-gate.mjs';

const workflowsDir = fileURLToPath(new URL('../../.github/workflows', import.meta.url));

const wf = (steps) => 'jobs:\n  analyze:\n    runs-on: x\n    steps:\n' + steps;
const gateError = /CODEQL_SARIF_UPLOAD_ENABLED/;
const uploadNeverError = /with\.upload: never/;
const unverifiable = /unverifiable|unparseable/;

const analyzer =
  [
    '      - name: Analyze',
    '        uses: github/codeql-action/analyze@0123456789',
    '        with:',
    '          upload: never',
  ].join('\n') + '\n';
const uploader =
  [
    '      - name: Upload SARIF',
    "        if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    '        uses: github/codeql-action/upload-sarif@0123456789',
    '        with:',
    '          sarif_file: sarif-js',
  ].join('\n') + '\n';

test('the real codeql.yml workflow passes the gate', () => {
  const text = readFileSync(new URL('../../.github/workflows/codeql.yml', import.meta.url), 'utf8');
  assert.deepEqual(validateWorkflow(text, 'codeql.yml'), []);
});

test('the real codeql.yml documents public SARIF upload opt-in without stale private-repo claims', () => {
  const text = readFileSync(new URL('../../.github/workflows/codeql.yml', import.meta.url), 'utf8');
  assert.match(text, /upload:\s*never/);
  assert.match(text, /if:\s*vars\.CODEQL_SARIF_UPLOAD_ENABLED\s*==\s*'true'/);
  assert.match(text, /uses:\s*github\/codeql-action\/upload-sarif@[0-9a-f]{40}/);
  assert.doesNotMatch(text, /This private repo sits in a free org/i);
  assert.doesNotMatch(text, /on a private\s+#?\s*repository/i);
});

function extractPullRequestBlock(uncommented) {
  const onMatch = uncommented.match(/^on:\n([\s\S]*?)(?=^[A-Za-z0-9_-]+:|(?![\s\S]))/m);
  if (!onMatch) return null;
  const prMatch = onMatch[1].match(
    /^  pull_request:\n([\s\S]*?)(?=^  [A-Za-z0-9_-]+:|(?![\s\S]))/m
  );
  return prMatch ? prMatch[1] : null;
}

function extractWorkflowSteps(uncommented) {
  const stepsMatch = uncommented.match(
    /^    steps:\n([\s\S]*?)(?=^  [A-Za-z0-9_-]+:|^[A-Za-z0-9_-]+:|(?![\s\S]))/m
  );
  if (!stepsMatch) return [];
  return stepsMatch[1]
    .split(/(?=^      - )/m)
    .map((block) => block.trimEnd())
    .filter((block) => /^      - /.test(block));
}

function findStepByName(steps, stepName) {
  return steps.find((step) => step.startsWith(`      - name: ${stepName}`));
}

test('the real codeql.yml omits pull_request paths filters and gates heavy steps with fail-closed diffing', () => {
  const raw = readFileSync(new URL('../../.github/workflows/codeql.yml', import.meta.url), 'utf8');
  const uncommented = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n');

  const prBlock = extractPullRequestBlock(uncommented);
  assert.ok(prBlock, 'pull_request trigger block missing');
  assert.doesNotMatch(
    prBlock,
    /\bpaths(?:-ignore)?:/,
    'pull_request must not use top-level paths or paths-ignore filter'
  );

  const steps = extractWorkflowSteps(uncommented);
  const checkoutStep = findStepByName(steps, 'Checkout');
  assert.ok(checkoutStep, 'Checkout step missing');
  assert.match(
    checkoutStep,
    /fetch-depth:\s*\$\{\{\s*github\.event_name != 'pull_request' && 1 \|\| 0\s*\}\}/
  );

  const scopeStep = findStepByName(steps, 'Detect relevant file changes');
  assert.ok(scopeStep, 'Detect relevant file changes step missing');
  assert.match(scopeStep, /^\s+id:\s*scope$/m);
  assert.doesNotMatch(scopeStep, /<\s*<\(\s*git\b/, 'git diff must not run in process substitution');
  assert.match(
    scopeStep,
    /if ! changed_files="\$\(git -c core\.quotePath=false diff --no-renames --name-only "\$\{BASE_SHA\}\.\.\.HEAD"\)"/
  );
  assert.match(
    scopeStep,
    /git diff failed;[\s\S]*?echo "should_run=true" >> "\$GITHUB_OUTPUT"/
  );

  for (const heavyStepName of [
    'Prepare Node for TypeScript extraction',
    'Initialize CodeQL',
    'Perform CodeQL Analysis',
    'Upload SARIF to code scanning',
    'Archive SARIF artifact',
  ]) {
    const step = findStepByName(steps, heavyStepName);
    assert.ok(step, `Missing expected step: ${heavyStepName}`);
    assert.match(
      step,
      /^        if:[^\n]*steps\.scope\.outputs\.should_run == 'true'/m,
      `Step "${heavyStepName}" must be gated on steps.scope.outputs.should_run == 'true'`
    );
  }
});

test('workflow contract helpers catch multi-line pull_request paths filters and ungated heavy steps', () => {
  const withPrPaths = [
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    '    types: [opened, synchronize]',
    '    paths:',
    "      - '**/*.mjs'",
    '  schedule:',
    "    - cron: '47 5 * * 1'",
  ].join('\n');
  const prBlock = extractPullRequestBlock(withPrPaths);
  assert.ok(prBlock);
  assert.match(prBlock, /\bpaths(?:-ignore)?:/);

  const withUngatedAnalyze = [
    'jobs:',
    '  analyze:',
    '    steps:',
    '      - name: Initialize CodeQL',
    "        if: steps.scope.outputs.should_run == 'true'",
    '        uses: github/codeql-action/init@536ab0cf61cdc964bbc218ac93b5274e7c297b2c',
    '      - name: Perform CodeQL Analysis',
    '        uses: github/codeql-action/analyze@536ab0cf61cdc964bbc218ac93b5274e7c297b2c',
  ].join('\n');
  const steps = extractWorkflowSteps(withUngatedAnalyze);
  const analyzeStep = findStepByName(steps, 'Perform CodeQL Analysis');
  assert.ok(analyzeStep);
  assert.doesNotMatch(
    analyzeStep,
    /^        if:[^\n]*steps\.scope\.outputs\.should_run == 'true'/m
  );
});

test('permits local SARIF extraction and explicitly opted-in upload', () => {
  assert.deepEqual(validateWorkflow(wf(analyzer + uploader)), []);
});

test('rejects implicit upload from an analyzer even if another step has upload: never', () => {
  const unsafe = analyzer.replace('          upload: never', '          ram: 1024');
  assert.match(validateWorkflow(wf(unsafe + analyzer)).join('\n'), uploadNeverError);
});

test('rejects an unguarded upload-sarif even if another step is gated', () => {
  const unsafe = uploader.replace("        if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'\n", '');
  assert.match(validateWorkflow(wf(uploader + unsafe)).join('\n'), gateError);
});

test('rejects an unrelated if-condition on upload-sarif', () => {
  const unsafe = uploader.replace("vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'", 'always()');
  assert.match(validateWorkflow(wf(unsafe)).join('\n'), gateError);
});

test('ignores commented-out CodeQL action mentions', () => {
  assert.deepEqual(
    validateWorkflow(wf('#      - uses: github/codeql-action/analyze@abc\n' + analyzer)),
    []
  );
});

test('rejects implicit upload regardless of an unrelated step disabling upload', () => {
  const unsafe = [
    '      - name: Analyze',
    '        uses: github/codeql-action/analyze@abc',
    '        with:',
    '          ram: 1024',
    '      - name: Some other action',
    '        uses: example/action@abc',
    '        with:',
    '          upload: never',
  ].join('\n');
  assert.equal(validateWorkflow(wf(unsafe)).length, 1);
});

test('rejects failure-only upload even when the analyzer claims upload: false', () => {
  const unsafe = analyzer.replace('          upload: never', '          upload: false');
  assert.match(validateWorkflow(wf(unsafe)).join('\n'), uploadNeverError);
});

test('rejects unguarded uploader whose step starts with an if key', () => {
  const unsafe =
    ['      - if: always()', '        uses: github/codeql-action/upload-sarif@0123456789'].join(
      '\n'
    ) + '\n';
  assert.match(validateWorkflow(wf(analyzer + unsafe)).join('\n'), gateError);
});

test('accepts opt-in-gated uploader whose step starts with an if key', () => {
  const safe =
    [
      "      - if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
      '        uses: github/codeql-action/upload-sarif@0123456789',
    ].join('\n') + '\n';
  assert.deepEqual(validateWorkflow(wf(analyzer + safe)), []);
});

test('rejects an ungated uploader with four-space YAML steps', () => {
  const unsafe = [
    '    - name: Unsafe SARIF',
    '      uses: github/codeql-action/upload-sarif@0123456789',
  ].join('\n');
  assert.match(validateWorkflow(wf(unsafe)).join('\n'), gateError);
});

test('rejects a continued YAML if condition that bypasses opt-in', () => {
  const unsafe = [
    '      - name: Unsafe SARIF',
    "        if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    "          || github.event_name == 'schedule'",
    '        uses: github/codeql-action/upload-sarif@0123456789',
  ].join('\n');
  assert.match(validateWorkflow(wf(unsafe)).join('\n'), gateError);
});

test('accepts a safe four-space step and a safe if-first step', () => {
  const safe = [
    '    - name: Analyze',
    '      uses: github/codeql-action/analyze@abc',
    '      with:',
    '        upload: never',
    "    - if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    '      uses: github/codeql-action/upload-sarif@abc',
  ].join('\n');
  assert.deepEqual(validateWorkflow(wf(safe)), []);
});

test('does not accept an unrelated env upload option for analyze', () => {
  const unsafe = [
    '      - name: Analyze',
    '        uses: github/codeql-action/analyze@abc',
    '        with:',
    '          ram: 1024',
    '        env:',
    '          upload: never',
  ].join('\n');
  assert.match(validateWorkflow(wf(unsafe)).join('\n'), uploadNeverError);
});

// Legal YAML forms that a line-based matcher missed. Each one is an ungated
// upload-sarif step and must be rejected.
const ungatedUploadForms = {
  'flow mapping': '      - { uses: github/codeql-action/upload-sarif@v4 }\n',
  'quoted key': '      - "uses": github/codeql-action/upload-sarif@v4\n',
  'single-quoted key': "      - 'uses': github/codeql-action/upload-sarif@v4\n",
  'extra spaces after dash': '      -   uses: github/codeql-action/upload-sarif@v4\n',
  'split plain scalar': '      - uses:\n          github/codeql-action/upload-sarif@v4\n',
  'folded scalar': '      - uses: >\n          github/codeql-action/upload-sarif@v4\n',
  'literal scalar': '      - uses: |-\n          github/codeql-action/upload-sarif@v4\n',
  'tagged scalar': '      - uses: !!str github/codeql-action/upload-sarif@v4\n',
  'anchored value': '      - uses: &a github/codeql-action/upload-sarif@v4\n',
  'anchored step': '      - &s\n        uses: github/codeql-action/upload-sarif@v4\n',
  'mixed-case owner': '      - uses: GitHub/CodeQL-Action/upload-sarif@v4\n',
  'merge key':
    '      - &base\n        name: base\n      - <<: *base\n        uses: github/codeql-action/upload-sarif@v4\n',
};
for (const [form, step] of Object.entries(ungatedUploadForms)) {
  test('rejects an ungated upload-sarif written as ' + form, () => {
    assert.match(validateWorkflow(wf(step)).join('\n'), gateError);
  });
}

test('rejects an ungated upload-sarif reused through an alias', () => {
  const text = wf(
    uploader + '      - &u\n        uses: github/codeql-action/upload-sarif@v4\n      - *u\n'
  );
  assert.equal(validateWorkflow(text).filter((p) => gateError.test(p)).length, 2);
});

test('rejects an analyze step in flow-mapping form without upload: never', () => {
  const text = wf('      - { uses: github/codeql-action/analyze@v4, with: { ram: 1024 } }\n');
  assert.match(validateWorkflow(text).join('\n'), uploadNeverError);
});

test('accepts a ${{ }}-wrapped opt-in condition', () => {
  const safe = uploader.replace(
    "vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    "${{ vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true' }}"
  );
  assert.deepEqual(validateWorkflow(wf(safe)), []);
});

test('accepts an opt-in condition narrowed by a conjunctive step output guard', () => {
  const safe = uploader.replace(
    "vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    "vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true' && steps.scope.outputs.should_run == 'true'"
  );
  assert.deepEqual(validateWorkflow(wf(safe)), []);
});

test('rejects a ${{ }}-wrapped condition with an extra clause', () => {
  const unsafe = uploader.replace(
    "vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    "${{ vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true' || always() }}"
  );
  assert.match(validateWorkflow(wf(unsafe)).join('\n'), gateError);
});

test('rejects an unbalanced ${{ wrapper on the opt-in condition', () => {
  const unsafe = uploader.replace(
    "        if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    '        if: "${{ vars.CODEQL_SARIF_UPLOAD_ENABLED == \'true\'"'
  );
  assert.match(validateWorkflow(wf(unsafe)).join('\n'), gateError);
});

for (const [form, withBlock] of Object.entries({
  'single-quoted value': "        with:\n          upload: 'never'\n",
  'double-quoted value': '        with:\n          upload: "never"\n',
  'space before colon': '        with:\n          upload : never\n',
  'flow mapping': '        with: { upload: never }\n',
})) {
  test('accepts analyze upload: never written as ' + form, () => {
    const text = wf(
      '      - name: Analyze\n        uses: github/codeql-action/analyze@abc\n' + withBlock
    );
    assert.deepEqual(validateWorkflow(text), []);
  });
}

test('does not flag CodeQL action text inside a run script', () => {
  const text = wf(
    [
      '      - name: Explain',
      '        run: |',
      '          echo "uses: github/codeql-action/upload-sarif@v4"',
      '          - uses: github/codeql-action/analyze@v4',
    ].join('\n') + '\n'
  );
  assert.deepEqual(validateWorkflow(text), []);
});

test('does not flag CodeQL action text inside a step name', () => {
  const text = wf(
    [
      '      - name: Verify github/codeql-action/upload-sarif@v4 gate',
      '        run: echo ok',
    ].join('\n') + '\n'
  );
  assert.deepEqual(validateWorkflow(text), []);
});

test('reports a CodeQL action reference outside a step uses field', () => {
  const text = 'jobs:\n  scan:\n    uses: github/codeql-action/upload-sarif@v4\n';
  assert.match(validateWorkflow(text).join('\n'), unverifiable);
});

test('reports an unparseable workflow instead of passing it', () => {
  const text = wf(
    '      - uses: github/codeql-action/upload-sarif@v4\n        uses: actions/checkout@v4\n'
  );
  assert.match(validateWorkflow(text).join('\n'), unverifiable);
});

test('every shipped workflow passes the gate', () => {
  const files = readdirSync(workflowsDir).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(files.length > 0, 'expected at least one workflow file');
  const problems = files.flatMap((file) =>
    validateWorkflow(readFileSync(path.join(workflowsDir, file), 'utf8'), file)
  );
  assert.deepEqual(problems, []);
});
