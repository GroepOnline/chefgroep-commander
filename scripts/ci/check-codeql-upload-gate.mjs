#!/usr/bin/env node
// CI-security preflight: a GHAS-free repository must not make implicit SARIF
// uploads. Check each CodeQL action step independently so an unrelated
// upload:never or conditional cannot conceal an unguarded upload step.
// GitHub code-scanning entitlement is opt-in through the repository variable
// CODEQL_SARIF_UPLOAD_ENABLED; absent/false means local SARIF artifacts only.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workflowsDir = fileURLToPath(new URL('../../.github/workflows', import.meta.url));
const stepStart = /^ {6}- [A-Za-z_][\w-]*:/;
const analyzeAction = /github\/codeql-action\/analyze@/;
const uploadAction = /github\/codeql-action\/upload-sarif@/;
const gatedUpload = /^(?: {6}- | {8})if:\s*(?:\$\{\{\s*)?vars\.CODEQL_SARIF_UPLOAD_ENABLED\s*==\s*'true'(?:\s*\}\})?\s*(?:#.*)?$/m;

export function validateWorkflow(text, file = 'workflow.yml') {
  const lines = text.split(/\r?\n/);
  const starts = lines.flatMap((line, index) => (stepStart.test(line) ? [index] : []));
  const problems = [];

  for (let n = 0; n < starts.length; n += 1) {
    const body = lines.slice(starts[n], starts[n + 1] ?? lines.length).join('\n');
    // Only the current step's own uses field can identify a CodeQL action.
    const uses = body.match(/^(?: {6}- | {8})uses:\s*([^\s#]+)/m)?.[1] ?? '';
    if (!analyzeAction.test(uses) && !uploadAction.test(uses)) continue;

    if (analyzeAction.test(uses)) {
      const withBlock = body.match(/^ {8}with:\s*\n((?: {10}[^\n]*\n?)*)/m)?.[1] ?? '';
      if (!/^ {10}upload:\s*never\s*(?:#.*)?$/m.test(withBlock)) {
        problems.push(file + ': CodeQL analyze step must set its own with.upload: never');
      }
    }
    if (uploadAction.test(uses) && !gatedUpload.test(body)) {
      problems.push(file + ": CodeQL upload-sarif step requires CODEQL_SARIF_UPLOAD_ENABLED == 'true'");
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = [];
  for (const file of readdirSync(workflowsDir)) {
    if (!/\.ya?ml$/.test(file)) continue;
    const text = readFileSync(path.join(workflowsDir, file), 'utf8');
    problems.push(...validateWorkflow(text, file));
  }
  for (const problem of problems) console.error('codeql-upload-gate: ' + problem);
  process.exitCode = problems.length ? 1 : 0;
}
