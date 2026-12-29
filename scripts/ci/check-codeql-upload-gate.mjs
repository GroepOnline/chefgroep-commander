#!/usr/bin/env node
// CI-security preflight: CodeQL analyze steps must never make implicit SARIF
// uploads, and upload-sarif steps must stay explicitly gated behind the
// repository variable CODEQL_SARIF_UPLOAD_ENABLED == 'true'. Check each CodeQL
// action step independently so an unrelated upload:never or conditional cannot
// conceal an unguarded upload step.
//
// Public GroepOnline/chefgroep-commander sets CODEQL_SARIF_UPLOAD_ENABLED=true
// to upload live SARIF to GitHub Code Scanning; private forks or mirrors
// without GHAS leave it unset and retain local SARIF artifacts without HTTP 403
// failures.
//
// Workflows are parsed as YAML rather than line-matched: flow mappings, quoted
// keys, block/folded scalars, anchors, aliases and merge keys are all legal
// GitHub workflow syntax and a line matcher fails open on them.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

const workflowsDir = fileURLToPath(new URL('../../.github/workflows', import.meta.url));
// GitHub resolves owner/repo of `uses:` case-insensitively.
const codeqlAction = /github\/codeql-action\/(analyze|upload-sarif)@/i;
const safeUploadCondition =
  /^\s*(?:vars\.CODEQL_SARIF_UPLOAD_ENABLED\s*==\s*'true'(?:\s*&&\s*steps\.[A-Za-z0-9_-]+\.outputs\.[A-Za-z0-9_-]+\s*==\s*'true')?|\$\{\{\s*vars\.CODEQL_SARIF_UPLOAD_ENABLED\s*==\s*'true'(?:\s*&&\s*steps\.[A-Za-z0-9_-]+\.outputs\.[A-Za-z0-9_-]+\s*==\s*'true')?\s*\}\})\s*$/;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function stepPath(trail) {
  return trail.length === 5 && trail[0] === 'jobs' && trail[2] === 'steps';
}

function checkStep(step, label, file, problems) {
  const action = step.uses.match(codeqlAction)[1].toLowerCase();
  if (action === 'analyze') {
    if (!isObject(step.with) || step.with.upload !== 'never') {
      problems.push(file + ': ' + label + ': CodeQL analyze step must set its own with.upload: never');
    }
  } else if (typeof step.if !== 'string' || !safeUploadCondition.test(step.if)) {
    problems.push(file + ': ' + label + ": CodeQL upload-sarif step requires CODEQL_SARIF_UPLOAD_ENABLED == 'true'");
  }
}

// Every CodeQL action reference must sit in a jobs.<id>.steps[].uses field,
// where it is validated. A reference anywhere else (a misplaced key, a
// reusable-workflow `uses`, a template block) cannot be proven safe and is
// reported instead of ignored. Step `run:` scripts and `name:` labels are
// non-action text.
function walk(node, trail, file, problems) {
  if (typeof node === 'string') {
    if (!codeqlAction.test(node)) return;
    if (stepPath(trail) && (trail[4] === 'run' || trail[4] === 'name')) return;
    if (!(stepPath(trail) && trail[4] === 'uses')) {
      problems.push(file + ': unverifiable CodeQL action reference at ' + trail.join('.'));
    }
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item, index) => walk(item, [...trail, index], file, problems));
    return;
  }
  if (!isObject(node)) return;
  if (trail.length === 4 && trail[0] === 'jobs' && trail[2] === 'steps' &&
      typeof node.uses === 'string' && codeqlAction.test(node.uses)) {
    const label = 'jobs.' + trail[1] + '.steps[' + trail[3] + ']';
    checkStep(node, label, file, problems);
  }
  for (const [key, value] of Object.entries(node)) {
    if (codeqlAction.test(key)) {
      problems.push(file + ': unverifiable CodeQL action reference in key at ' + [...trail, key].join('.'));
    }
    walk(value, [...trail, key], file, problems);
  }
}

export function validateWorkflow(text, file = 'workflow.yml') {
  const doc = parseDocument(text, { merge: true, prettyErrors: false });
  if (doc.errors.length) {
    return [file + ': unparseable workflow YAML: ' + doc.errors[0].message.split('\n')[0]];
  }
  let data;
  try {
    data = doc.toJS({ maxAliasCount: 1000 });
  } catch (error) {
    return [file + ': unparseable workflow YAML: ' + String(error.message).split('\n')[0]];
  }
  const problems = [];
  walk(data, [], file, problems);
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
