#!/usr/bin/env node
// Preflight for the recurring class `Analyze/Perform CodeQL Analysis` failing
// at the SARIF upload step: code scanning upload requires GitHub Advanced
// Security, which this private repo does not have in the free org. A workflow
// that runs codeql analyze without `upload: false` (or without a runtime
// advanced_security probe gating the upload step) will fail in CI for every
// pushed change. See .compound-engineering/artifacts/solutions/environment/
// codeql-sarif-upload-needs-ghas.md.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workflowsDir = fileURLToPath(
  new URL('../../.github/workflows', import.meta.url)
);

const problems = [];
for (const file of readdirSync(workflowsDir)) {
  if (!/\.ya?ml$/.test(file)) continue;
  const full = path.join(workflowsDir, file);
  const text = readFileSync(full, 'utf8');
  if (!/codeql-action\/(analyze|upload-sarif)@/.test(text)) continue;
  const hasLocalEmit = /^\s*upload:\s*false\s*$/m.test(text);
  const hasRuntimeGate = /advanced_security/.test(text);
  if (!hasLocalEmit && !hasRuntimeGate) {
    problems.push(
      `${file}: codeql-action upload path is not gated — add \`upload: false\` ` +
        'plus a runtime advanced_security probe, or the job fails at SARIF ' +
        'upload on this GHAS-free org (see solutions/codeql-sarif-upload-needs-ghas)'
    );
  }
}

for (const p of problems) console.error(`codeql-upload-gate: ${p}`);
process.exit(problems.length ? 1 : 0);
