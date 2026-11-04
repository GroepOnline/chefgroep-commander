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
const stepStart = /^( *)- [A-Za-z_][\w-]*:/;
const analyzeAction = /github\/codeql-action\/analyze@/;
const uploadAction = /github\/codeql-action\/upload-sarif@/;
const safeUploadCondition = /^(?:\x24\x7b\x7b\s*)?vars\.CODEQL_SARIF_UPLOAD_ENABLED\s*==\s*'true'(?:\s*\}\})?\s*(?:#.*)?$/;

// Follow each YAML list item's indentation instead of assuming a fixed column.
// This prevents adjacent CodeQL steps from being mistaken for one step.
function yamlStepBlocks(lines) {
  const starts = lines.flatMap((line, index) => {
    const match = line.match(stepStart);
    return match ? [{ index, indent: match[1].length }] : [];
  });
  return starts.map((start, n) => {
    const end = starts.slice(n + 1).find((item) => item.indent <= start.indent)?.index ?? lines.length;
    return { indent: start.indent, lines: lines.slice(start.index, end) };
  });
}

function ownField(step, field) {
  const start = new RegExp('^ {' + step.indent + '}- ' + field + ':\\s*(.*)$');
  const child = new RegExp('^ {' + (step.indent + 2) + '}' + field + ':\\s*(.*)$');
  for (let index = 0; index < step.lines.length; index += 1) {
    const match = step.lines[index].match(index === 0 ? start : child);
    if (match) return { index, value: match[1], indent: step.indent + 2 };
  }
  return null;
}

function hasContinuedCondition(step, condition) {
  for (let index = condition.index + 1; index < step.lines.length; index += 1) {
    const line = step.lines[index];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    // YAML folds indented continuation lines into a plain scalar.
    // A safe first line must not mask an unguarded multiline condition.
    return line.match(/^ */)[0].length > condition.indent;
  }
  return false;
}

export function validateWorkflow(text, file = 'workflow.yml') {
  const lines = text.split(/\r?\n/);
  const problems = [];

  for (const step of yamlStepBlocks(lines)) {
    const uses = ownField(step, 'uses')?.value.split(/\s+#/)[0].trim() ?? '';
    if (!analyzeAction.test(uses) && !uploadAction.test(uses)) continue;

    if (analyzeAction.test(uses)) {
      const withField = ownField(step, 'with');
      let uploadLine = false;
      if (withField) {
        for (const line of step.lines.slice(withField.index + 1)) {
          if (!line.trim() || /^\s*#/.test(line)) continue;
          const indent = line.match(/^ */)[0].length;
          if (indent <= withField.indent) break;
          if (indent === withField.indent + 2 && /^ *upload:\s*never\s*(?:#.*)?$/.test(line)) {
            uploadLine = true;
          }
        }
      }
      if (!uploadLine) {
        problems.push(file + ': CodeQL analyze step must set its own with.upload: never');
      }
    }
    if (uploadAction.test(uses)) {
      const condition = ownField(step, 'if');
      if (!condition || !safeUploadCondition.test(condition.value) || hasContinuedCondition(step, condition)) {
        problems.push(file + ": CodeQL upload-sarif step requires CODEQL_SARIF_UPLOAD_ENABLED == 'true'");
      }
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
