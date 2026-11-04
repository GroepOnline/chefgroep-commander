import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateWorkflow } from '../../scripts/ci/check-codeql-upload-gate.mjs';

const analyzer = [
  '      - name: Analyze',
  '        uses: github/codeql-action/analyze@0123456789',
  '        with:',
  '          upload: never',
].join('\n') + '\n';
const uploader = [
  '      - name: Upload SARIF',
  "        if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
  '        uses: github/codeql-action/upload-sarif@0123456789',
  '        with:',
  '          sarif_file: sarif-js',
].join('\n') + '\n';

test('permits local SARIF extraction and explicitly opted-in upload', () => {
  assert.deepEqual(validateWorkflow(analyzer + uploader), []);
});

test('rejects implicit upload from an analyzer even if another step has upload: false', () => {
  const unsafe = analyzer.replace('          upload: never', '          ram: 1024');
  assert.match(validateWorkflow(unsafe + analyzer).join('\n'), /with\.upload: never/);
});

test('rejects an unguarded upload-sarif even if another step is gated', () => {
  const unsafe = uploader.replace("        if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'\n", '');
  assert.match(validateWorkflow(uploader + unsafe).join('\n'), /CODEQL_SARIF_UPLOAD_ENABLED/);
});

test('rejects an unrelated if-condition on upload-sarif', () => {
  const unsafe = uploader.replace("vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'", 'always()');
  assert.match(validateWorkflow(unsafe).join('\n'), /CODEQL_SARIF_UPLOAD_ENABLED/);
});

test('ignores commented-out CodeQL action mentions', () => {
  assert.deepEqual(validateWorkflow('#      - uses: github/codeql-action/analyze@abc\n' + analyzer), []);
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
    '          upload: false',
  ].join('\n');
  assert.equal(validateWorkflow(unsafe).length, 1);
});

test('rejects failure-only upload even when the analyzer claims upload: false', () => {
  const unsafe = analyzer.replace('          upload: never', '          upload: false');
  assert.match(validateWorkflow(unsafe).join('\n'), /with\.upload: never/);
});

test('rejects unguarded uploader whose step starts with an if key', () => {
  const unsafe = [
    '      - if: always()',
    '        uses: github/codeql-action/upload-sarif@0123456789',
    '        with:',
    '          sarif_file: sarif-js',
  ].join('\n') + '\n';
  assert.match(validateWorkflow(analyzer + unsafe).join('\n'), /CODEQL_SARIF_UPLOAD_ENABLED/);
});

test('accepts opt-in-gated uploader whose step starts with an if key', () => {
  const safe = [
    "      - if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    '        uses: github/codeql-action/upload-sarif@0123456789',
    '        with:',
    '          sarif_file: sarif-js',
  ].join('\n') + '\n';
  assert.deepEqual(validateWorkflow(analyzer + safe), []);
});

test('rejects an ungated uploader with four-space YAML steps', () => {
  const unsafe = [
    '    - name: Unsafe SARIF',
    '      uses: github/codeql-action/upload-sarif@0123456789',
  ].join('\n');
  assert.match(validateWorkflow(unsafe).join('\n'), /CODEQL_SARIF_UPLOAD_ENABLED/);
});

test('rejects a continued YAML if condition that bypasses opt-in', () => {
  const unsafe = [
    '      - name: Unsafe SARIF',
    "        if: vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'",
    "          || github.event_name == 'schedule'",
    '        uses: github/codeql-action/upload-sarif@0123456789',
  ].join('\n');
  assert.match(validateWorkflow(unsafe).join('\n'), /CODEQL_SARIF_UPLOAD_ENABLED/);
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
  assert.deepEqual(validateWorkflow(safe), []);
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
  assert.match(validateWorkflow(unsafe).join('\n'), /with\.upload: never/);
});
