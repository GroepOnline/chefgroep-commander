import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateWorkflow } from '../../scripts/ci/check-codeql-upload-gate.mjs';

const workflowsDir = fileURLToPath(new URL('../../.github/workflows', import.meta.url));

const analyzer =
  [
    '      - name: Analyze',
    '        uses: github/codeql-action/analyze@0123456789',
    '        with:',
    '          upload: false',
  ].join('\n') + '\n';
const uploader =
  [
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
  const unsafe = analyzer.replace('          upload: false', '          ram: 1024');
  assert.match(validateWorkflow(unsafe + analyzer).join('\n'), /with\.upload: false/);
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
  assert.deepEqual(
    validateWorkflow('#      - uses: github/codeql-action/analyze@abc\n' + analyzer),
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
    '          upload: false',
  ].join('\n');
  assert.equal(validateWorkflow(unsafe).length, 1);
});

test('the shipped workflows satisfy the gate', () => {
  const files = readdirSync(workflowsDir).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(files.length > 0, 'expected at least one workflow file');
  const problems = files.flatMap((file) =>
    validateWorkflow(readFileSync(path.join(workflowsDir, file), 'utf8'), file)
  );
  assert.deepEqual(problems, []);
});
